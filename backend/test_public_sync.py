import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("public_sync", Path(__file__).parent / "app/core/public_sync.py")
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)


class PublicSyncTest(unittest.TestCase):
    def git(self, *args, cwd=None):
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, encoding="utf-8").stdout.strip()

    def repositories(self, root):
        remote, app, other = root / "remote.git", root / "app", root / "other"
        self.git("init", "--bare", str(remote))
        self.git("init", "-b", "main", str(app))
        self.git("config", "user.name", "Test", cwd=app)
        self.git("config", "user.email", "test@example.org", cwd=app)
        (app / "activos.json").write_text('[{"v":1}]', encoding="utf-8")
        (app / "INVENTARIO/pendientes").mkdir(parents=True)
        (app / "uploads").mkdir()
        (app / "uploads/eliminado.pdf").write_bytes(b"archivo de prueba")
        (app / "uploads/conservado.pdf").write_bytes(b"archivo vigente")
        self.git("add", ".", cwd=app)
        self.git("commit", "-m", "base", cwd=app)
        self.git("remote", "add", "origin", str(remote), cwd=app)
        self.git("push", "origin", "main", cwd=app)
        return remote, app, other

    def clone_for_field(self, remote, other):
        self.git("clone", "--branch", "main", str(remote), str(other))
        self.git("config", "user.name", "Test", cwd=other)
        self.git("config", "user.email", "test@example.org", cwd=other)

    def test_publication_preserves_main_and_detects_concurrent_edits(self):
        with tempfile.TemporaryDirectory() as tmp:
            remote, app, other = self.repositories(Path(tmp))
            original_head = self.git("rev-parse", "HEAD", cwd=app)
            (app / "activos.json").write_text('[{"v":2}]', encoding="utf-8")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            published_head = self.git("--git-dir", str(remote), "rev-parse", "main")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            self.assertEqual(self.git("--git-dir", str(remote), "rev-parse", "main"), published_head)
            self.assertEqual(self.git("rev-parse", "HEAD", cwd=app), original_head)
            self.assertEqual(self.git("diff", "--cached", "--name-only", cwd=app), "")
            self.assertEqual(self.git("--git-dir", str(remote), "for-each-ref", "--format=%(refname)", "refs/heads"), "refs/heads/main")
            self.assertEqual(self.git("--git-dir", str(remote), "show", "main:activos.json"), '[{"v":2}]')
            self.clone_for_field(remote, other)
            (other / "activos.json").write_text('[{"v":3}]', encoding="utf-8")
            self.git("commit", "-am", "Cambio externo", cwd=other)
            self.git("push", "origin", "main", cwd=other)
            (app / "activos.json").write_text('[{"v":4}]', encoding="utf-8")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "error")
            self.assertEqual(self.git("--git-dir", str(remote), "show", "main:activos.json"), '[{"v":3}]')

    def test_field_intake_and_receipt_preserve_remote_deletions(self):
        with tempfile.TemporaryDirectory() as tmp:
            remote, app, other = self.repositories(Path(tmp))
            (app / "activos.json").write_text('[{"v":2}]', encoding="utf-8")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            self.clone_for_field(remote, other)
            package = "INVENTARIO/pendientes/cambios_PRUEBA_123.json"
            (other / package).parent.mkdir(parents=True)
            (other / package).write_text('{"cambios":[{"uid":"PRUEBA"}]}', encoding="utf-8")
            self.git("add", package, cwd=other)
            self.git("rm", "uploads/eliminado.pdf", cwd=other)
            self.git("commit", "-m", "Lote de campo y retiro de adjunto", cwd=other)
            self.git("push", "origin", "main", cwd=other)

            (app / "INVENTARIO/sincronizacion_campo.json").write_text(
                '{"operaciones":{"prueba":{"estado":"SINCRONIZADO"}}}', encoding="utf-8"
            )
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            self.assertTrue((app / "uploads/eliminado.pdf").is_file())
            self.assertEqual(self.git("--git-dir", str(remote), "show", f"main:{package}"), '{"cambios":[{"uid":"PRUEBA"}]}')
            self.assertEqual(self.git("--git-dir", str(remote), "ls-tree", "main", "--", "uploads/eliminado.pdf"), "")
            self.assertIn("SINCRONIZADO", self.git("--git-dir", str(remote), "show", "main:INVENTARIO/sincronizacion_campo.json"))
            head = self.git("--git-dir", str(remote), "rev-parse", "main")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            self.assertEqual(self.git("--git-dir", str(remote), "rev-parse", "main"), head)

    def test_stale_local_dashboard_code_does_not_block_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            remote, app, other = self.repositories(Path(tmp))
            (app / "activos.json").write_text('[{"v":2}]', encoding="utf-8")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            self.clone_for_field(remote, other)
            for name in ("index.html", "app.js"):
                (app / name).write_text("versión anterior", encoding="utf-8")
                (other / name).write_text("versión publicada", encoding="utf-8")
            self.git("add", "index.html", "app.js", cwd=other)
            self.git("commit", "-m", "Actualizar interfaz", cwd=other)
            self.git("push", "origin", "main", cwd=other)
            (app / "INVENTARIO/sincronizacion_campo.json").write_text('{"operaciones":{}}', encoding="utf-8")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "success")
            for name in ("index.html", "app.js"):
                self.assertEqual(self.git("--git-dir", str(remote), "show", f"main:{name}"), "versión publicada")

    def test_first_publication_requires_current_main(self):
        with tempfile.TemporaryDirectory() as tmp:
            remote, app, other = self.repositories(Path(tmp))
            self.clone_for_field(remote, other)
            (other / "activos.json").write_text('[{"v":2}]', encoding="utf-8")
            self.git("commit", "-am", "Actualización externa", cwd=other)
            self.git("push", "origin", "main", cwd=other)

            (app / "activos.json").write_text('[{"v":3}]', encoding="utf-8")
            self.assertEqual(sync.publish_dashboard(str(app))["status"], "error")
            self.assertEqual(self.git("--git-dir", str(remote), "show", "main:activos.json"), '[{"v":2}]')


if __name__ == "__main__":
    unittest.main()

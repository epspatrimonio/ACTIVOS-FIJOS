"""Publish dashboard exports on top of the current Pages branch.

The temporary repository keeps the application's working tree and index untouched.
"""
import os
import subprocess
import tempfile


PUBLIC_FILES = (
    "index.html", "app.js", "activos.json", "celulares.json",
    "inventario_fisico.json", "bienes_terceros.json", "salidas.json",
    "transferencias.json", "catalogos_usuario.json", "regularizacion.json",
    "vehiculos_completo.json", "inventario_unificado.json", "catalogos_inventario.json",
)
PUBLIC_DIRECTORIES = ("uploads", "soat_pdfs", "tive_pdfs")


def publish_dashboard(repo_root):
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"

    def run(args, cwd=None, *, check=True, extra_env=None):
        return subprocess.run(args, cwd=cwd, env=extra_env or env, check=check,
                              capture_output=True, text=True, timeout=120)

    try:
        source_git = ["git", "-c", f"safe.directory={repo_root}", "-C", repo_root]
        remote = run(source_git + ["remote", "get-url", "origin"]).stdout.strip()
        # Fetch both branches without modifying the application's Git index or refs.
        with tempfile.TemporaryDirectory(prefix="activos-pages-") as tmp:
            run(["git", "init", "--bare", tmp])
            git = ["git", f"--git-dir={tmp}"]
            run(git + ["fetch", "--no-tags", remote,
                       "+refs/heads/main:refs/heads/pages-base",
                       "+refs/heads/master:refs/heads/app-base"])
            base = run(git + ["merge-base", "pages-base", "app-base"]).stdout.strip()
            last_sync = run(git + ["log", "--first-parent", "-1", "--format=%H",
                                   "--grep=^Actualizar datos del dashboard público$",
                                   "--grep=^Actualizar responsable de obras y ubicación en Satipo$",
                                   "pages-base"]).stdout.strip()
            if last_sync:
                base = last_sync
            paths = [p for p in PUBLIC_FILES + PUBLIC_DIRECTORIES
                     if os.path.exists(os.path.join(repo_root, p))]
            # Stop if the public branch has independent changes to exported files.
            # This protects web-created records from being silently overwritten.
            changed = run(git + ["diff", "--name-only", base, "pages-base", "--"] + paths).stdout.splitlines()
            conflicts = []
            for path in changed:
                local_path = os.path.join(repo_root, path)
                if not os.path.isfile(local_path):
                    conflicts.append(path)
                    continue
                local_hash = run(git + ["hash-object", "--", local_path]).stdout.strip()
                remote_hash = run(git + ["rev-parse", f"pages-base:{path}"], check=False)
                if remote_hash.returncode != 0 or local_hash != remote_hash.stdout.strip():
                    conflicts.append(path)
            if conflicts:
                return {"status": "error", "message": "Hay cambios en la página que deben integrarse antes de publicar.", "detail": "\n".join(conflicts)}
            run(git + ["read-tree", "pages-base"])
            work_git = git + [f"--work-tree={repo_root}"]
            run(work_git + ["add", "--"] + paths, cwd=repo_root)
            diff = run(git + ["diff", "--cached", "--quiet", "pages-base"], check=False)
            if diff.returncode == 0:
                return {"status": "success", "message": "Los archivos publicados ya están actualizados."}
            if diff.returncode != 1:
                raise RuntimeError("No se pudo comparar la publicación con GitHub.")
            tree = run(git + ["write-tree"]).stdout.strip()
            commit_env = env.copy()
            commit_env.update({"GIT_AUTHOR_NAME": "Sincronización Activos Fijos", "GIT_AUTHOR_EMAIL": "sync@localhost",
                               "GIT_COMMITTER_NAME": "Sincronización Activos Fijos", "GIT_COMMITTER_EMAIL": "sync@localhost"})
            commit = run(git + ["commit-tree", tree, "-p", "pages-base", "-m", "Actualizar datos del dashboard público"], extra_env=commit_env).stdout.strip()
            run(git + ["push", remote, f"{commit}:refs/heads/main"])
            return {"status": "success", "message": "Datos enviados a GitHub Pages. La publicación puede tardar unos minutos.", "commit": commit}
    except (subprocess.SubprocessError, OSError, RuntimeError) as exc:
        detail = getattr(exc, "stderr", None) or str(exc)
        # Remote URLs can contain credentials; never expose them in the UI.
        if "remote" in locals() and remote:
            detail = detail.replace(remote, "[repositorio remoto]")
        return {"status": "error", "message": "Los datos se exportaron, pero no se pudieron publicar en GitHub.", "detail": detail.strip()}

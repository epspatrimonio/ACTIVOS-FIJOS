"""Publish dashboard exports on top of the current Pages branch.

The temporary repository keeps the application's working tree and index untouched.
"""
import os
import subprocess
import tempfile


PUBLIC_DATA_FILES = (
    "activos.json", "celulares.json",
    "inventario_fisico.json", "bienes_terceros.json", "salidas.json",
    "transferencias.json", "catalogos_usuario.json", "regularizacion.json",
    "vehiculos_completo.json", "inventario_unificado.json", "catalogos_inventario.json",
)
PUBLIC_FILES = (
    *PUBLIC_DATA_FILES,
    *(f"public_dashboard/{filename}" for filename in PUBLIC_DATA_FILES),
    "INVENTARIO/inventario_unificado.json", "INVENTARIO/catalogos_inventario.json",
    "INVENTARIO/sincronizacion_campo.json",
)
PUBLIC_DIRECTORIES = ("uploads", "soat_pdfs", "tive_pdfs")
PAGES_REF = "refs/heads/main"
PUBLISH_SUBJECT = "Actualizar datos del dashboard público"


def publish_dashboard(repo_root):
    for _ in range(3):
        result = _publish_dashboard_once(repo_root)
        if result["status"] != "retry":
            return result
    return {"status": "error", "message": "La rama pública cambió durante la sincronización. Vuelve a publicar."}


def _publish_dashboard_once(repo_root):
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"

    def run(args, cwd=None, *, check=True, extra_env=None):
        return subprocess.run(args, cwd=cwd, env=extra_env or env, check=check,
                              capture_output=True, encoding="utf-8", errors="replace", timeout=120)

    try:
        source_git = ["git", "-c", f"safe.directory={repo_root}", "-C", repo_root]
        remote = run(source_git + ["remote", "get-url", "origin"]).stdout.strip()
        # Use the current main tree without modifying the application's checkout.
        with tempfile.TemporaryDirectory(prefix="activos-pages-") as tmp:
            run(["git", "init", "--bare", tmp])
            git = ["git", f"--git-dir={tmp}"]
            run(git + ["fetch", "--no-tags", remote, f"{PAGES_REF}:refs/heads/pages-base"])
            run(git + ["read-tree", "pages-base"])
            paths = [p for p in PUBLIC_FILES + PUBLIC_DIRECTORIES
                     if os.path.exists(os.path.join(repo_root, p))]
            work_git = git + [f"--work-tree={repo_root}"]
            if paths:
                run(work_git + ["add", "--"] + paths, cwd=repo_root)
            diff_paths = ["--name-only", "--no-renames", "-z"]
            staged = set(run(git + ["diff", "--cached", *diff_paths, "pages-base", "--"]).stdout.split("\0")) - {""}
            if not staged:
                return {"status": "success", "message": "Los archivos publicados ya están actualizados."}

            base = run(git + ["log", "--first-parent", "-1", "--format=%H",
                              f"--grep=^{PUBLISH_SUBJECT}$",
                              "--grep=^Actualizar responsable de obras y ubicación en Satipo$",
                              "pages-base"]).stdout.strip()
            if not base:
                base = run(git + ["rev-parse", "pages-base"]).stdout.strip()
                local_head = run(source_git + ["rev-parse", "HEAD"], check=False)
                if local_head.returncode or local_head.stdout.strip() != base:
                    return {"status": "error", "message": "Actualiza la copia local desde main para iniciar la publicación."}

            # Only revisit the history for attachments about to be added back.
            additions = set(run(git + ["diff", "--cached", "--diff-filter=A", *diff_paths, "pages-base", "--",
                                       *PUBLIC_DIRECTORIES]).stdout.split("\0")) - {""}
            preserved_deletions = {path for path in additions if run(git + [
                "log", "-1", "--first-parent", "--diff-merges=first-parent", "--diff-filter=D", "--format=%H",
                "pages-base", "--", f":(literal){path}",
            ]).stdout.strip()}
            if preserved_deletions:
                run(work_git + ["update-index", "--force-remove", "--", *sorted(preserved_deletions)], cwd=repo_root)
                staged -= preserved_deletions
            if not staged:
                return {"status": "success", "message": "Los archivos publicados ya están actualizados."}

            remote_changes = run(git + ["diff", *diff_paths, base, "pages-base", "--"]).stdout
            conflicts = sorted(staged & set(remote_changes.split("\0")))
            if conflicts:
                return {"status": "error", "message": "Hay cambios en la página que deben integrarse antes de publicar.", "detail": "\n".join(conflicts)}

            tree = run(git + ["write-tree"]).stdout.strip()
            commit_env = env.copy()
            commit_env.update({"GIT_AUTHOR_NAME": "Sincronización Activos Fijos", "GIT_AUTHOR_EMAIL": "sync@localhost",
                               "GIT_COMMITTER_NAME": "Sincronización Activos Fijos", "GIT_COMMITTER_EMAIL": "sync@localhost"})
            commit = run(git + ["commit-tree", tree, "-p", "pages-base", "-m", PUBLISH_SUBJECT], extra_env=commit_env).stdout.strip()
            pushed = run(git + ["push", "--porcelain", remote, f"{commit}:{PAGES_REF}"], check=False)
            push_output = pushed.stdout + pushed.stderr
            if pushed.returncode and any(reason in push_output for reason in ("fetch first", "non-fast-forward", "failed to update ref")):
                return {"status": "retry"}
            pushed.check_returncode()
            return {"status": "success", "message": "Datos enviados a GitHub Pages. La publicación puede tardar unos minutos.", "commit": commit}
    except (subprocess.SubprocessError, OSError, RuntimeError) as exc:
        detail = getattr(exc, "stderr", None) or str(exc)
        # Remote URLs can contain credentials; never expose them in the UI.
        if "remote" in locals() and remote:
            detail = detail.replace(remote, "[repositorio remoto]")
        return {"status": "error", "message": "Los datos se exportaron, pero no se pudieron publicar en GitHub.", "detail": detail.strip()}

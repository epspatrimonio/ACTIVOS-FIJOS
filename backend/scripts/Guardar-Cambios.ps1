<#
.SYNOPSIS
Revisa una lista exacta de archivos de codigo y, con -Publicar, confirma el commit en main.
.EXAMPLE
.\backend\scripts\Guardar-Cambios.ps1 -Archivos 'INVENTARIO/app.js','INVENTARIO/index.html'
.EXAMPLE
.\backend\scripts\Guardar-Cambios.ps1 -Archivos 'INVENTARIO/app.js','INVENTARIO/index.html' -Mensaje 'Ajustar buscador de campo' -Publicar
.NOTES
Ejecutar desde la copia de trabajo de main. Para renombrar un archivo, lista la ruta anterior y la nueva.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidateNotNullOrEmpty()]
    [string[]]$Archivos,

    [string]$Mensaje,

    [switch]$Publicar
)

$ErrorActionPreference = 'Stop'

function Invoke-RepositoryGit {
    & git -c core.quotepath=false --literal-pathspecs @args
    if ($LASTEXITCODE -ne 0) {
        throw "Git no pudo completar '$($args[0])' (codigo $LASTEXITCODE)."
    }
}

function Assert-ExpectedFiles {
    param(
        [string[]]$Expected,
        [AllowEmptyCollection()]
        [string[]]$Actual
    )
    $missing = @($Expected | Where-Object { $Actual -cnotcontains $_ })
    $extra = @($Actual | Where-Object { $Expected -cnotcontains $_ })
    if ($missing.Count -gt 0 -or $extra.Count -gt 0) {
        throw "La lista de archivos no coincide. Faltan [$($missing -join ', ')]. Sobran [$($extra -join ', ')]."
    }
}

function Show-OtherChanges {
    param([string[]]$Selected, [string]$SourcePattern)

    $pending = @(
        Invoke-RepositoryGit diff --name-only --no-renames --
        Invoke-RepositoryGit diff --cached --name-only --no-renames --
        Invoke-RepositoryGit ls-files --others --exclude-standard --
        Invoke-RepositoryGit ls-files --others --ignored --exclude-standard -- backend/app backend/scripts frontend/src |
            Where-Object { $_ -match $SourcePattern -and $_ -notmatch '/(?:backups|node_modules|__pycache__|\.venv)/' }
    )
    $outside = @($pending | Where-Object { $Selected -cnotcontains $_ } | Sort-Object -Unique)
    if ($outside.Count -gt 0) {
        Write-Host 'Archivos pendientes fuera de la lista seleccionada'
        $outside | Write-Host
    }
}

if ((Invoke-RepositoryGit branch --show-current) -ne 'main') {
    throw 'Ejecuta el comando desde la copia de trabajo de main.'
}
if ($Publicar -and [string]::IsNullOrWhiteSpace($Mensaje)) {
    throw 'Indica el mensaje del commit con -Mensaje.'
}
if (Test-Path Env:GIT_INDEX_FILE) {
    throw 'Ejecuta el comando con el indice normal del repositorio.'
}

$root = Invoke-RepositoryGit rev-parse --show-toplevel
$sourcePattern = '^(?:(?:backend/(?:app|scripts)/.+\.(?:py|ps1))|backend/test_[^/]+\.py|frontend/src/.+\.(?:js|jsx|ts|tsx|css|html)|frontend/(?:index\.html|package(?:-lock)?\.json|vite\.config\.js)|(?:(?:INVENTARIO|public_dashboard)/)?(?:app\.js|index\.html)|\.gitignore)$'
$expected = @(
    foreach ($file in $Archivos) {
        $path = $file.Replace('\', '/')
        if ($path -notmatch $sourcePattern -or $path -match '(?:^|/)(?:\.{1,2}|\.git|backups|node_modules|__pycache__|\.venv)(?:/|$)' -or $path -match '[\r\n:]') {
            throw "El comando de codigo no admite esta ruta: $file"
        }
        if (Test-Path -LiteralPath (Join-Path $root $path) -PathType Container) {
            throw "Indica archivos concretos: $file"
        }
        $path
    }
)
if (@($expected | Sort-Object -Unique).Count -ne $expected.Count) {
    throw 'La lista contiene archivos duplicados.'
}

Push-Location -LiteralPath $root
try {
    if (@(Invoke-RepositoryGit diff --cached --name-only --).Count -gt 0) {
        throw 'Ya hay archivos preparados en Git. Revisa el indice antes de continuar.'
    }

    if ($Publicar) {
        Invoke-RepositoryGit fetch --no-tags origin main
        $base = Invoke-RepositoryGit rev-parse FETCH_HEAD
        $head = Invoke-RepositoryGit rev-parse HEAD
        if ($head -ne $base) {
            & git merge-base --is-ancestor $head $base
            if ($LASTEXITCODE -ne 0) {
                throw 'La copia local tiene commits que GitHub no tiene. Revisalos antes de publicar.'
            }
            Invoke-RepositoryGit merge --ff-only --no-overwrite-ignore $base
        }
    }

    # Review the exact staged set in an isolated index before modifying the real one.
    $index = Join-Path ([IO.Path]::GetTempPath()) ('activos-indice-' + [Guid]::NewGuid().ToString('N'))
    try {
        $env:GIT_INDEX_FILE = $index
        Invoke-RepositoryGit read-tree HEAD
        Invoke-RepositoryGit add -f -A -- @expected
        $preview = @(Invoke-RepositoryGit diff --cached --name-only --no-renames --)
        Assert-ExpectedFiles -Expected $expected -Actual $preview
        Invoke-RepositoryGit diff --cached --check
        Invoke-RepositoryGit diff --cached --name-status --no-renames --
    } finally {
        Remove-Item Env:GIT_INDEX_FILE
        if (Test-Path -LiteralPath $index) {
            Remove-Item -LiteralPath $index
        }
    }
    Show-OtherChanges -Selected $expected -SourcePattern $sourcePattern
    if (-not $Publicar) {
        Write-Host 'Revision lista. Usa -Publicar y -Mensaje para registrar y enviar estos archivos.'
        return
    }

    if ((Invoke-RepositoryGit rev-parse HEAD) -ne $base -or @(Invoke-RepositoryGit diff --cached --name-only --).Count -gt 0) {
        throw 'La rama o el indice cambiaron durante la revision. Revisa la copia antes de continuar.'
    }

    Invoke-RepositoryGit add -f -A -- @expected
    $staged = @(Invoke-RepositoryGit diff --cached --name-only --no-renames --)
    Assert-ExpectedFiles -Expected $expected -Actual $staged
    Invoke-RepositoryGit diff --cached --check
    Invoke-RepositoryGit commit -m $Mensaje

    $commit = Invoke-RepositoryGit rev-parse HEAD
    $committed = @(Invoke-RepositoryGit diff-tree --no-commit-id --name-only --no-renames -r $commit)
    Assert-ExpectedFiles -Expected $expected -Actual $committed
    if ((Invoke-RepositoryGit rev-parse "${commit}^") -ne $base) {
        throw 'La base del commit cambio. Revisa el historial local antes de enviarlo.'
    }
    if (@(Invoke-RepositoryGit status --porcelain --untracked-files=all -- @expected).Count -gt 0) {
        throw 'Un archivo seleccionado cambio despues del commit. Revisa la copia local antes del push.'
    }

    Write-Host "Commit local $commit"
    Invoke-RepositoryGit push origin "${commit}:refs/heads/main"
    Invoke-RepositoryGit fetch --no-tags origin main
    Invoke-RepositoryGit merge-base --is-ancestor $commit FETCH_HEAD
    Write-Host "Commit confirmado en GitHub $commit"

} finally {
    Pop-Location
}

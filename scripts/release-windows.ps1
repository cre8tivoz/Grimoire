<#
Local Windows release builder: the Windows half of scripts/release-local.sh.

GitHub runners never build Grimoire, and NSIS installers cannot be built on the
release Mac, so this runs on a Windows PC.

Usage (PowerShell 7):
  scripts/release-windows.ps1 vX.Y.Z            # test, build, checksum
  scripts/release-windows.ps1 vX.Y.Z -Publish   # + attach to the GitHub release

Run scripts/release-local.sh --publish on the Mac first. It creates the tag and
the release that -Publish adds the installer to.
#>
#Requires -Version 7
param(
    [Parameter(Mandatory)][string]$Tag,
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

function Assert-Exit([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed with exit code $LASTEXITCODE." }
}

# The installer is named after the version in tauri.conf.json, so a tag that
# does not match would publish a file with the wrong version in its name.
$version = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
if ($Tag -ne "v$version") { throw "Tag $Tag does not match the app version $version." }

if ($Publish) {
    # The Mac and Windows files in one release must come from the same commit.
    if (git status --porcelain) { throw 'The working tree has changes. Commit or stash them before publishing.' }
    git fetch origin "+refs/tags/${Tag}:refs/tags/${Tag}"
    Assert-Exit "Fetching tag $Tag"
    if ((git rev-parse HEAD) -ne (git rev-parse "$Tag^{commit}")) { throw "HEAD is not at $Tag. Check out the tag first." }
}

Write-Host '==> 1/4 Install and build the frontend'
npm ci
Assert-Exit 'npm ci'
npm run build
Assert-Exit 'npm run build'

Write-Host '==> 2/4 Test gate (frontend + Rust)'
$tests = @(
    Start-ThreadJob -Name 'npm test' {
        Set-Location $using:root
        npm test 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw 'failed' }
    }
    Start-ThreadJob -Name 'cargo test' {
        cargo test --manifest-path "$using:root/src-tauri/Cargo.toml" 2>&1 | Out-String
        if ($LASTEXITCODE -ne 0) { throw 'failed' }
    }
)
$null = $tests | Wait-Job
$failed = $tests | Where-Object State -ne 'Completed'
foreach ($job in $failed) { Receive-Job $job -ErrorAction SilentlyContinue | Write-Host }
if ($failed) { throw "Test gate failed: $($failed.Name -join ', ')." }
Write-Host 'Tests passed.'

Write-Host '==> 3/4 Build the NSIS installer'
# Rust and C code store the path of each source file in the program, and those
# paths hold this PC's user name. Replace them before anything is compiled.
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $HOME '.cargo' }
$saved = @{ RUSTFLAGS = $env:CARGO_ENCODED_RUSTFLAGS; CL = $env:CL }
try {
    $env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$cargoHome=cargo", "--remap-path-prefix=$root=grimoire" -join [char]0x1f
    # aws-lc-sys compiles from the short (8.3) form of its folder, so trim both.
    $shortCargoHome = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($cargoHome).ShortPath
    $env:CL = "/d1trimfile:`"$cargoHome`" /d1trimfile:`"$shortCargoHome`" $($saved.CL)"
    # Cargo does not notice a changed CL, so it would reuse C code built without it.
    cargo clean --release --manifest-path src-tauri/Cargo.toml -p aws-lc-sys -p libsqlite3-sys -p ring
    Assert-Exit 'cargo clean'
    npm run tauri -- build --bundles nsis
    Assert-Exit 'tauri build'
} finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $saved.RUSTFLAGS
    $env:CL = $saved.CL
}

# Do not trust the flags: look for this PC's paths in the finished program.
$bytes = [IO.File]::ReadAllBytes("$root/src-tauri/target/release/grimoire.exe")
$text = [Text.Encoding]::Latin1.GetString($bytes).Replace("`0", '')
foreach ($private in $HOME, $cargoHome, $root, "\Users\$env:USERNAME\") {
    foreach ($form in $private, $private.Replace('\', '/')) {
        if ($text.Contains($form, [StringComparison]::OrdinalIgnoreCase)) { throw "The built program contains a path from this PC: $form" }
    }
}
Write-Host 'No paths from this PC in the program.'

# Take the exact file. The bundle folder keeps installers from older versions.
$name = "Grimoire_${version}_x64-setup.exe"
$built = "src-tauri/target/release/bundle/nsis/$name"
if (-not (Test-Path $built)) { throw "No installer found at $built." }

Write-Host '==> 4/4 Checksum'
$null = New-Item -ItemType Directory -Force release-assets
Copy-Item $built "release-assets/$name" -Force
$hash = (Get-FileHash "release-assets/$name" -Algorithm SHA256).Hash.ToLower()
"$hash  $name" | Out-File -Encoding ascii release-assets/grimoire-exe-sha256.txt
Write-Host "release-assets/$name"
Write-Host "SHA-256 $hash"

if ($Publish) {
    # No --clobber: replacing a file that users already downloaded needs a new tag.
    gh release upload $Tag "release-assets/$name" release-assets/grimoire-exe-sha256.txt
    Assert-Exit 'gh release upload'
    Write-Host "Attached to $Tag."
} else {
    Write-Host "Dry run only. Publish with: scripts/release-windows.ps1 $Tag -Publish"
}

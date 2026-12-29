# One-click start script for WenFlow

param(
    [switch]$NoBrowser,
    [switch]$Setup,
    [switch]$EditEnv,
    [switch]$SkipPrisma,
    [switch]$UseNginx,
    [switch]$Lan,
    [string]$Domain = '',
    [string]$NginxExePath = '',
    [string]$LanIP = ''
)

$ErrorActionPreference = 'Stop'

# Shared backend/.env helpers live in scripts/lib/wenflow-env.psm1.
# 环境文件函数已收敛到公共模块，修复时改模块，不要在这里恢复副本。
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$wenflowEnvModulePath = Join-Path $scriptDir 'scripts\lib\wenflow-env.psm1'
if (-not (Test-Path -LiteralPath $wenflowEnvModulePath)) {
    Write-Host "Shared env module not found: $wenflowEnvModulePath" -ForegroundColor Red
    exit 1
}

Import-Module -Name $wenflowEnvModulePath -DisableNameChecking

function Test-ServiceReady {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Url,
        [int]$RetryCount = 30,
        [int]$DelaySeconds = 2
    )

    for ($i = 0; $i -lt $RetryCount; $i++) {
        try {
            $response = Invoke-WebRequest -Uri $Url -Method Get -UseBasicParsing
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300) {
                return $true
            }
        } catch {
            Start-Sleep -Seconds $DelaySeconds
        }
    }

    return $false
}

function Test-BackendAiConfigured {
    param(
        [string]$ReadyzUrl = 'http://localhost:3001/readyz'
    )

    try {
        $raw = (Invoke-WebRequest -Uri $ReadyzUrl -Method Get -UseBasicParsing -TimeoutSec 3).Content
        $json = $raw | ConvertFrom-Json
        return ($json.checks.aiConfiguration -eq 'ok')
    } catch {
        return $false
    }
}

function Get-PortOwnerProcess {
    param(
        [Parameter(Mandatory = $true)]
        [int]$Port
    )

    try {
        $connections = Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue
        foreach ($connection in $connections) {
            if ($connection.OwningProcess) {
                return Get-Process -Id $connection.OwningProcess -ErrorAction SilentlyContinue
            }
        }
    } catch {
        return $null
    }

    return $null
}

function Assert-PortAvailable {
    param(
        [Parameter(Mandatory = $true)]
        [int]$Port,
        [Parameter(Mandatory = $true)]
        [string]$Purpose
    )

    $owner = Get-PortOwnerProcess -Port $Port
    if ($null -eq $owner) {
        return
    }

    Write-Host "Port $Port is already in use by $($owner.ProcessName) (PID: $($owner.Id))." -ForegroundColor Red
    Write-Host "Stop that process before starting WenFlow $Purpose." -ForegroundColor Yellow
    exit 1
}

function Ensure-NpmDependencies {
    param(
        [Parameter(Mandatory = $true)]
        [string]$ProjectPath,
        [Parameter(Mandatory = $true)]
        [string]$ProjectName,
        [Parameter(Mandatory = $true)]
        [string]$ProbeModule
    )

    $nodeModulesPath = Join-Path $ProjectPath 'node_modules'
    $depsReady = Test-Path $nodeModulesPath
    if ($depsReady) {
        Push-Location $ProjectPath
        try {
            & node -e 'require.resolve(process.argv[1])' $ProbeModule *> $null
            $depsReady = ($LASTEXITCODE -eq 0)
        } catch {
            $depsReady = $false
        } finally {
            Pop-Location
        }
    }
    if ($depsReady) {
        return
    }

    Write-Host "$ProjectName dependencies missing or incomplete, running npm ci..." -ForegroundColor Yellow
    Push-Location $ProjectPath
    try {
        npm ci
        if ($LASTEXITCODE -ne 0) {
            Write-Host "npm ci failed in $ProjectName" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

function Stop-LaunchedProcess {
    param([System.Diagnostics.Process]$Process)

    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            & taskkill.exe /PID $Process.Id /T /F 2>$null | Out-Null
        }
    } catch {
        # 启动进程可能已自行退出；清理失败不覆盖原始启动错误
    }
}

function Ensure-PrismaReady {
    param(
        [Parameter(Mandatory = $true)]
        [string]$BackendPath
    )

    Write-Host "Generating Prisma clients and deploying migrations..." -ForegroundColor Yellow
    Push-Location $BackendPath
    try {
        npm run prisma:prepare
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Prisma migration deployment failed. Existing databases may require baseline audit or a side-by-side rebuild." -ForegroundColor Red
            Write-Host "Run: npm run prisma:baseline:audit" -ForegroundColor Yellow
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

function Ensure-CoreAgentPromptsSync {
    param(
        [Parameter(Mandatory = $true)]
        [string]$BackendPath
    )

    Write-Host "Syncing core agent prompts from code..." -ForegroundColor Yellow
    Push-Location $BackendPath
    try {
        npm run prompts:sync-core
        if ($LASTEXITCODE -ne 0) {
            Write-Host "core agent prompt sync failed" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

function Ensure-FrontendBuild {
    param(
        [Parameter(Mandatory = $true)]
        [string]$FrontendPath
    )

    Write-Host "Building frontend for Nginx..." -ForegroundColor Yellow
    Push-Location $FrontendPath
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) {
            Write-Host "frontend build failed" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

function Get-NormalizedOrigin {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Value
    )

    $trimmed = $Value.Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) {
        return ''
    }

    if ($trimmed.EndsWith('/')) {
        $trimmed = $trimmed.TrimEnd('/')
    }

    return $trimmed
}

function Resolve-ServerName {
    param(
        [AllowEmptyString()]
        [string]$DomainValue = '',
        [Parameter(Mandatory = $true)]
        [string]$EnvPath
    )

    $candidate = [string]$DomainValue
    $candidate = $candidate.Trim()
    if ([string]::IsNullOrWhiteSpace($candidate)) {
        $frontendUrl = Get-EnvValue -Path $EnvPath -Key 'FRONTEND_URL'
        $candidate = $frontendUrl.Trim()
    }

    if ([string]::IsNullOrWhiteSpace($candidate)) {
        return 'localhost'
    }

    $candidate = $candidate.TrimEnd('/')
    if ($candidate -match '^https?://') {
        try {
            $uri = [System.Uri]$candidate
            if (-not [string]::IsNullOrWhiteSpace($uri.Host)) {
                return $uri.Host
            }
        } catch {
        }
    }

    if ($candidate.Contains('/')) {
        $candidate = $candidate.Split('/')[0]
    }

    return $candidate
}

function Resolve-NginxExecutable {
    param(
        [string]$PreferredPath
    )

    if (-not [string]::IsNullOrWhiteSpace($PreferredPath)) {
        if (Test-Path $PreferredPath) {
            return $PreferredPath
        }

        Write-Host "Nginx executable not found: $PreferredPath" -ForegroundColor Red
        exit 1
    }

    $nginxCommand = Get-Command nginx -ErrorAction SilentlyContinue
    if ($nginxCommand) {
        return $nginxCommand.Source
    }

    Write-Host "Nginx not found in PATH. Install Nginx or use -NginxExePath." -ForegroundColor Red
    exit 1
}

function Ensure-BackendEnvForNginx {
    param(
        [Parameter(Mandatory = $true)]
        [string]$EnvPath,
        [Parameter(Mandatory = $true)]
        [string]$ServerName
    )

    $defaultLocalCorsOrigin = 'http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173'
    if ($ServerName -eq 'localhost') {
        $frontendUrl = 'http://localhost'
        $corsOrigin = $defaultLocalCorsOrigin
    } else {
        $frontendUrl = "https://$ServerName"
        $corsOrigin = "https://$ServerName,http://$ServerName,$defaultLocalCorsOrigin"
    }

    Set-EnvValue -Path $EnvPath -Key 'FRONTEND_URL' -Value $frontendUrl
    Set-EnvValue -Path $EnvPath -Key 'CORS_ORIGIN' -Value $corsOrigin
    Set-EnvValue -Path $EnvPath -Key 'TRUST_PROXY' -Value '127.0.0.1'

    Write-Host "Updated backend env for Nginx mode:" -ForegroundColor DarkGray
    Write-Host "  FRONTEND_URL=$frontendUrl" -ForegroundColor DarkGray
    Write-Host "  CORS_ORIGIN=$corsOrigin" -ForegroundColor DarkGray
    Write-Host "  TRUST_PROXY=127.0.0.1" -ForegroundColor DarkGray
}

function Ensure-NginxReady {
    param(
        [Parameter(Mandatory = $true)]
        [string]$NginxExecutable,
        [Parameter(Mandatory = $true)]
        [string]$RuntimeDir,
        [Parameter(Mandatory = $true)]
        [string]$ConfigFileName,
        [Parameter(Mandatory = $true)]
        [string]$ServerName,
        [Parameter(Mandatory = $true)]
        [string]$FrontendDistPath,
        [string]$ListenAddress = '127.0.0.1',
        [int]$BackendPort = 3001
    )

    if (-not (Test-Path $RuntimeDir)) {
        New-Item -ItemType Directory -Path $RuntimeDir | Out-Null
    }

    $logsDir = Join-Path $RuntimeDir 'logs'
    if (-not (Test-Path $logsDir)) {
        New-Item -ItemType Directory -Path $logsDir | Out-Null
    }

    $tempDir = Join-Path $RuntimeDir 'temp'
    if (-not (Test-Path $tempDir)) {
        New-Item -ItemType Directory -Path $tempDir | Out-Null
    }

    $frontendDistNginxPath = $FrontendDistPath.Replace('\', '/')
    $nginxHome = Split-Path -Parent $NginxExecutable
    $mimeTypesPath = (Join-Path $nginxHome 'conf\mime.types').Replace('\', '/')
    if (-not (Test-Path ($mimeTypesPath -replace '/', '\\'))) {
        Write-Host "Nginx mime.types not found near executable: $mimeTypesPath" -ForegroundColor Red
        exit 1
    }

    $configTemplate = @'
worker_processes  1;

error_log  logs/error.log warn;
pid        logs/nginx.pid;

events {
    worker_connections  1024;
}

http {
    include       __MIME_TYPES__;
    default_type  application/octet-stream;

    sendfile        on;
    keepalive_timeout  65;

    client_body_temp_path temp/client_body;
    proxy_temp_path       temp/proxy;
    fastcgi_temp_path     temp/fastcgi;
    uwsgi_temp_path       temp/uwsgi;
    scgi_temp_path        temp/scgi;

    server {
        listen       __LISTEN_ADDRESS__:80;
        server_name  __SERVER_NAME__;

        client_max_body_size 2m;

        # Host 必须原样透传（含端口）；用 $host 会丢端口，导致后端 CSRF 同源校验失败。
        root __FRONTEND_DIST__;
        index index.html;

        location ^~ /api/materials {
            client_max_body_size 11m;
            proxy_pass http://127.0.0.1:__BACKEND_PORT__;
            proxy_http_version 1.1;
            proxy_set_header Host $http_host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_read_timeout 300s;
        }

        # 专题包导入：整包导出（声明 + 至多 100 份资料）可超过 2MB；后端该路由 JSON 上限 50MB，
        # 这里 51m 对齐生产 nginx.docker.conf，避免本地/联调导入 >2MB 合法包被 413。
        location = /api/admin/topic-packs/import {
            client_max_body_size 51m;
            proxy_pass http://127.0.0.1:__BACKEND_PORT__;
            proxy_http_version 1.1;
            proxy_set_header Host $http_host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_read_timeout 300s;
        }

        location /api {
            proxy_pass http://127.0.0.1:__BACKEND_PORT__;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection 'upgrade';
            proxy_set_header Host $http_host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_cache_bypass $http_upgrade;
            proxy_read_timeout 300s;
        }

        location ~ ^/(health|livez|readyz)$ {
            access_log off;
            proxy_pass http://127.0.0.1:__BACKEND_PORT__;
            proxy_set_header Host $http_host;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-For $remote_addr;
        }

        gzip on;
        gzip_vary on;
        gzip_proxied any;
        gzip_comp_level 6;
        gzip_types text/plain text/css text/xml text/javascript application/json application/javascript application/xml+rss application/rss+xml font/truetype font/opentype application/vnd.ms-fontobject image/svg+xml;

        location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {
            expires 1y;
            add_header Cache-Control "public, immutable";
        }

        location / {
            try_files $uri $uri/ /index.html;
        }
    }
}
'@

    $configContent = $configTemplate
    $configContent = $configContent.Replace('__MIME_TYPES__', $mimeTypesPath)
    $configContent = $configContent.Replace('__LISTEN_ADDRESS__', $ListenAddress)
    $configContent = $configContent.Replace('__SERVER_NAME__', "$ServerName localhost 127.0.0.1")
    $configContent = $configContent.Replace('__FRONTEND_DIST__', $frontendDistNginxPath)
    $configContent = $configContent.Replace('__BACKEND_PORT__', [string]$BackendPort)

    $configPath = Join-Path $RuntimeDir $ConfigFileName
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($configPath, $configContent, $utf8NoBom)

    Write-Host "Validating Nginx config..." -ForegroundColor Yellow
    & $NginxExecutable -t -p "$RuntimeDir\" -c $ConfigFileName
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Nginx config validation failed" -ForegroundColor Red
        exit $LASTEXITCODE
    }

    $pidFile = Join-Path $RuntimeDir 'logs\nginx.pid'
    $canReload = $false
    if (Test-Path $pidFile) {
        try {
            $pidValue = (Get-Content -Path $pidFile | Select-Object -First 1).Trim()
            if ($pidValue -match '^\d+$') {
                $existingProcess = Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue
                if ($existingProcess) {
                    $canReload = $true
                }
            }
        } catch {
            $canReload = $false
        }
    }

    if ($canReload) {
        Write-Host "Reloading Nginx..." -ForegroundColor Yellow
        & $NginxExecutable -s reload -p "$RuntimeDir\" -c $ConfigFileName
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Nginx reload failed, trying fresh start..." -ForegroundColor DarkYellow
            & $NginxExecutable -p "$RuntimeDir\" -c $ConfigFileName
            if ($LASTEXITCODE -ne 0) {
                Write-Host "Nginx start failed" -ForegroundColor Red
                exit $LASTEXITCODE
            }
        }
    } else {
        Write-Host "Starting Nginx..." -ForegroundColor Yellow
        & $NginxExecutable -p "$RuntimeDir\" -c $ConfigFileName
        if ($LASTEXITCODE -ne 0) {
            Write-Host "Nginx start failed" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    }
}

Write-Host "Starting WenFlow..." -ForegroundColor Cyan

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$backendPath = Join-Path $scriptDir 'backend'
$frontendPath = Join-Path $scriptDir 'frontend'
$contractsPath = Join-Path $scriptDir 'packages\contracts'
$backendEnvPath = Join-Path $backendPath '.env'
$setupScriptPath = Join-Path $scriptDir 'setup-env.ps1'

if (-not (Test-Path $backendPath)) {
    Write-Host "Backend directory not found: $backendPath" -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $frontendPath)) {
    Write-Host "Frontend directory not found: $frontendPath" -ForegroundColor Red
    exit 1
}

Ensure-EnvFileHealthy -Path $backendEnvPath

if ($EditEnv) {
    if (-not (Test-Path $setupScriptPath)) {
        Write-Host "setup-env.ps1 not found: $setupScriptPath" -ForegroundColor Red
        exit 1
    }

    & $setupScriptPath -EditOnly
    exit $LASTEXITCODE
}

if ($Setup) {
    if (-not (Test-Path $setupScriptPath)) {
        Write-Host "setup-env.ps1 not found: $setupScriptPath" -ForegroundColor Red
        exit 1
    }

    & $setupScriptPath -NoPause
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}

$jwtSecret = Get-EnvValue -Path $backendEnvPath -Key 'JWT_SECRET'
$encryptionKeys = Get-EnvValue -Path $backendEnvPath -Key 'SECRET_ENCRYPTION_KEYS'
$encryptionKeyId = Get-EnvValue -Path $backendEnvPath -Key 'SECRET_ENCRYPTION_CURRENT_KEY_ID'
$needsEnvSetup = (-not (Test-Path $backendEnvPath)) -or [string]::IsNullOrWhiteSpace($jwtSecret) -or $jwtSecret.Length -lt 32 -or [string]::IsNullOrWhiteSpace($encryptionKeys) -or [string]::IsNullOrWhiteSpace($encryptionKeyId)
if ($needsEnvSetup) {
    if (-not (Test-Path $setupScriptPath)) {
        Write-Host "Missing backend/.env and setup helper not found: $setupScriptPath" -ForegroundColor Red
        exit 1
    }

    Write-Host "Bootstrapping backend/.env automatically (security keys + local defaults)..." -ForegroundColor Yellow
    & $setupScriptPath -Auto -NoPause
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}

Assert-RequiredEnvConfiguration -EnvPath $backendEnvPath
Assert-SafeSqliteDatabaseUrl -EnvPath $backendEnvPath

if ($Lan) {
    $lanAdminPassword = Read-EnvValue -Path $backendEnvPath -Key 'INIT_ADMIN_PASSWORD'
    if ([string]::IsNullOrWhiteSpace($lanAdminPassword)) {
        Write-Host ''
        Write-Host '==============================================================' -ForegroundColor Red
        Write-Host '  [安全提示] 尚未设置 INIT_ADMIN_PASSWORD' -ForegroundColor Red
        Write-Host '  -Lan 会把前端、API 与管理后台开放到局域网；当前开发环境会用' -ForegroundColor Yellow
        Write-Host '  文档公开的内置默认管理员口令创建账号，同网段设备可直接登录。' -ForegroundColor Yellow
        Write-Host '  建议先在 backend/.env 设置强口令并重启；首次登录后请立即改密。' -ForegroundColor Yellow
        Write-Host '==============================================================' -ForegroundColor Red
        $lanAnswer = Read-Host '仍要以当前配置开启局域网监听吗？(y/N)'
        if ($lanAnswer -notmatch '^[Yy]') {
            Write-Host '已取消启动。请先在 backend/.env 设置 INIT_ADMIN_PASSWORD。' -ForegroundColor Yellow
            exit 1
        }
    }
}

Ensure-NpmDependencies -ProjectPath $contractsPath -ProjectName 'Contracts' -ProbeModule 'zod'
Ensure-NpmDependencies -ProjectPath $backendPath -ProjectName 'Backend' -ProbeModule 'ts-node/register'
Ensure-NpmDependencies -ProjectPath $frontendPath -ProjectName 'Frontend' -ProbeModule 'vite'

if (-not $SkipPrisma) {
    Ensure-PrismaReady -BackendPath $backendPath
    Ensure-CoreAgentPromptsSync -BackendPath $backendPath
} else {
    Write-Host "Skipping Prisma setup due to -SkipPrisma" -ForegroundColor DarkYellow
}

$lanActive = $false
if ($Lan) {
    $localIP = Get-LocalIPAddress -PreferredIP $LanIP
    if ([string]::IsNullOrWhiteSpace($localIP)) {
        Write-Host "Warning: Could not detect local IP address. LAN mode will be skipped." -ForegroundColor Yellow
    } else {
        $currentCors = Get-EnvValue -Path $backendEnvPath -Key 'CORS_ORIGIN'
        $lanOrigins = "http://$localIP`:5173", "http://$localIP`:3000"
        $existingOrigins = $currentCors -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }
        $newOrigins = @()
        foreach ($origin in $lanOrigins) {
            if ($origin -notin $existingOrigins) {
                $newOrigins += $origin
            }
        }
        if ($newOrigins.Count -gt 0) {
            $allOrigins = @($existingOrigins) + $newOrigins
            $updatedCors = ($allOrigins -join ',').Trim()
            Set-EnvValue -Path $backendEnvPath -Key 'CORS_ORIGIN' -Value $updatedCors
            Write-Host "Added LAN IP to CORS_ORIGIN: $($newOrigins -join ', ')" -ForegroundColor Green
        } else {
            Write-Host "LAN IP already in CORS_ORIGIN: $localIP" -ForegroundColor DarkGray
        }
        # 默认只监听回环；只有显式 -Lan 且取得局域网地址时，才在拉起子进程的瞬间临时注入监听地址。
        $lanActive = $true
    }
}

$serverName = 'localhost'
if ($UseNginx) {
    $serverName = Resolve-ServerName -DomainValue $Domain -EnvPath $backendEnvPath
    $serverName = Get-NormalizedOrigin -Value $serverName
    if ([string]::IsNullOrWhiteSpace($serverName)) {
        $serverName = 'localhost'
    }

    Ensure-BackendEnvForNginx -EnvPath $backendEnvPath -ServerName $serverName
}

Write-Host "Checking ports..." -ForegroundColor Yellow
Assert-PortAvailable -Port 3001 -Purpose 'backend'
if (-not $UseNginx) {
    Assert-PortAvailable -Port 5173 -Purpose 'frontend'
} else {
    Assert-PortAvailable -Port 80 -Purpose 'Nginx gateway'
}

# -UseNginx 的前端构建 / Nginx 可执行文件解析放在拉起后端之前：
# 这些预检失败时尚未启动任何后端进程，不会留下占端口的孤儿。
$nginxExecutable = $null
$nginxRuntimeDir = $null
$nginxConfigFile = $null
$frontendDistPath = $null
if ($UseNginx) {
    $nginxExecutable = Resolve-NginxExecutable -PreferredPath $NginxExePath
    Ensure-FrontendBuild -FrontendPath $frontendPath
    $nginxRuntimeDir = Join-Path $scriptDir 'runtime\nginx'
    $nginxConfigFile = 'wenflow.nginx.conf'
    $frontendDistPath = Join-Path $frontendPath 'dist'
    if (-not (Test-Path $frontendDistPath)) {
        Write-Host "Frontend dist folder missing: $frontendDistPath" -ForegroundColor Red
        exit 1
    }
}

Write-Host "Starting backend on port 3001..." -ForegroundColor Green
# 只在该子进程创建时注入 HOST，随后立即恢复调用者环境；--foreground 让后端留在本进程树内便于失败清理。
$previousHost = [Environment]::GetEnvironmentVariable('HOST', 'Process')
if ($lanActive) { [Environment]::SetEnvironmentVariable('HOST', '0.0.0.0', 'Process') }
try {
    $backendProc = Start-Process -FilePath 'powershell' -ArgumentList '-NoExit', '-Command', 'npm run dev:server -- --foreground' -WorkingDirectory $backendPath -PassThru
} finally {
    [Environment]::SetEnvironmentVariable('HOST', $previousHost, 'Process')
}

Write-Host "Waiting for backend health check..." -ForegroundColor Yellow
$backendReady = Test-ServiceReady -Url 'http://127.0.0.1:3001/readyz'
if ($backendReady) {
    Write-Host "Backend is ready." -ForegroundColor Green
} else {
    Write-Host "Backend did not become ready in time. Check the backend window for errors." -ForegroundColor Red
    Stop-LaunchedProcess -Process $backendProc
    exit 1
}

if ($UseNginx) {
    $nginxReady = $false
    try {
        $nginxListenAddress = if ($lanActive) { '0.0.0.0' } else { '127.0.0.1' }
        Ensure-NginxReady -NginxExecutable $nginxExecutable -RuntimeDir $nginxRuntimeDir -ConfigFileName $nginxConfigFile -ServerName $serverName -FrontendDistPath $frontendDistPath -ListenAddress $nginxListenAddress -BackendPort 3001

        Write-Host "Waiting for Nginx health check..." -ForegroundColor Yellow
        $nginxReady = Test-ServiceReady -Url 'http://127.0.0.1/readyz'
        if (-not $nginxReady) {
            Write-Host "Nginx health check failed. See runtime/nginx/logs/error.log" -ForegroundColor Red
        }
        if (-not $nginxReady) { exit 1 }
        Write-Host "Nginx gateway is ready." -ForegroundColor Green

    $aiConfigured = if ($backendReady) { Test-BackendAiConfigured -ReadyzUrl 'http://127.0.0.1:3001/readyz' } else { $false }
    $browserUrl = "http://$serverName"
    if ($serverName -eq 'localhost') {
        $browserUrl = 'http://localhost'
    }
    $launchUrl = if ($aiConfigured) { $browserUrl } else { "$browserUrl/admin/overview" }

    if (-not $NoBrowser) {
        Write-Host "Opening browser: $launchUrl" -ForegroundColor Cyan
        Start-Process $launchUrl
    }

    Write-Host "`nNginx deployment startup finished." -ForegroundColor Green
    Write-Host "Backend health: http://localhost:3001/health"
    Write-Host "Gateway health: http://127.0.0.1/health"
    Write-Host "Frontend UI:    $browserUrl"
    Write-Host "Admin UI:       $browserUrl/admin"
    Write-Host "Nginx config:   runtime/nginx/$nginxConfigFile"
    if (-not $aiConfigured) {
        Write-Host "`n[Onboarding] AI model provider is not configured yet. Complete setup in Admin UI: $browserUrl/admin/overview" -ForegroundColor Yellow
    }
        exit 0
    } finally {
        if (-not $nginxReady) {
            # 原路径在 Nginx 校验/启动/健康检查失败时只 exit，会遗留后端（前台托管后仍在本次进程树内）。
            try { & $nginxExecutable -s quit -p "$nginxRuntimeDir\" -c $nginxConfigFile *> $null } catch { }
            Stop-LaunchedProcess -Process $backendProc
        }
    }
}

Write-Host "Starting frontend on port 5173..." -ForegroundColor Green
$previousViteHost = [Environment]::GetEnvironmentVariable('VITE_DEV_HOST', 'Process')
if ($lanActive) { [Environment]::SetEnvironmentVariable('VITE_DEV_HOST', '0.0.0.0', 'Process') }
try {
    $frontendProc = Start-Process -FilePath 'powershell' -ArgumentList '-NoExit', '-Command', 'npm run dev' -WorkingDirectory $frontendPath -PassThru
} finally {
    [Environment]::SetEnvironmentVariable('VITE_DEV_HOST', $previousViteHost, 'Process')
}

Write-Host "Waiting for frontend dev server..." -ForegroundColor Yellow
$frontendReady = Test-ServiceReady -Url 'http://127.0.0.1:5173'
if ($frontendReady) {
    Write-Host "Frontend is ready." -ForegroundColor Green
} else {
    Write-Host "Frontend did not become ready in time. Check the frontend window for errors." -ForegroundColor Red
    Stop-LaunchedProcess -Process $frontendProc
    Stop-LaunchedProcess -Process $backendProc
    exit 1
}

$aiConfigured = if ($backendReady) { Test-BackendAiConfigured -ReadyzUrl 'http://127.0.0.1:3001/readyz' } else { $false }
$launchUrl = if ($aiConfigured) { 'http://localhost:5173' } else { 'http://localhost:5173/admin/overview' }

if (-not $NoBrowser) {
    Write-Host "Opening browser: $launchUrl" -ForegroundColor Cyan
    Start-Process $launchUrl
}

Write-Host "`nDevelopment environment startup finished." -ForegroundColor Green
Write-Host "Backend health: http://localhost:3001/health"
Write-Host "Backend API:    http://localhost:3001/api"
Write-Host "Frontend UI:    http://localhost:5173"
Write-Host "Admin UI:       http://localhost:5173/admin"
if (-not $aiConfigured) {
    $initAdminName = Get-EnvValue -Path $backendEnvPath -Key 'INIT_ADMIN_NAME'
    if ([string]::IsNullOrWhiteSpace($initAdminName)) { $initAdminName = 'admin' }
    $customPwd = Read-EnvValue -Path $backendEnvPath -Key 'INIT_ADMIN_PASSWORD'
    Write-Host "`n[Onboarding] AI model key is not configured yet (zero-key startup ready)." -ForegroundColor Yellow
    Write-Host "  1. Open Admin Console: $launchUrl" -ForegroundColor Yellow
    if ([string]::IsNullOrWhiteSpace($customPwd)) {
        Write-Host "  2. Default dev admin:  $initAdminName / ChangeMe_2026_Admin" -ForegroundColor Yellow
    } else {
        Write-Host "  2. Admin account:      $initAdminName (using INIT_ADMIN_PASSWORD from backend/.env)" -ForegroundColor Yellow
    }
    Write-Host "  3. Follow the welcome checklist to connect your LLM API endpoint & model." -ForegroundColor Yellow
}

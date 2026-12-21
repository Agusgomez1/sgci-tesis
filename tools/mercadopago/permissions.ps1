param([Parameter(Mandatory=$true)][string]$Root, [switch]$DirectoryOnly, [string]$FileNamesJson = '["qr.json","point.json"]')
$ErrorActionPreference = 'Stop'
try {
    $currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $allowedSids = @($currentSid, 'S-1-5-18')
    $paths = @($Root)
    if (-not $DirectoryOnly) {
        foreach ($name in ($FileNamesJson | ConvertFrom-Json)) {
            if ($name -notmatch '^[a-zA-Z0-9][a-zA-Z0-9.-]*$') { throw 'Invalid child name' }
            $paths += Join-Path $Root $name
        }
    }
    $restricted = $true
    foreach ($path in $paths) {
        $item = Get-Item -LiteralPath $path -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { $restricted = $false }
        $acl = Get-Acl -LiteralPath $path
        $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
        if ($owner -ne $currentSid) { $restricted = $false }
        if ($path -eq $Root -and -not $acl.AreAccessRulesProtected) { $restricted = $false }
        $hasOwner = $false
        foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq 'Allow') {
                if ($rule.IdentityReference.Value -notin $allowedSids) { $restricted = $false }
                if ($rule.IdentityReference.Value -eq $currentSid) { $hasOwner = $true }
            }
        }
        if (-not $hasOwner) { $restricted = $false }
    }
    @{ restricted = $restricted } | ConvertTo-Json -Compress
} catch { '{"restricted":false}' }

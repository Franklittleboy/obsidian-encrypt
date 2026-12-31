using namespace System.Security.Cryptography

# Windows PowerShell 5.1 / .NET Framework. Only random wrapping material
# crosses these pipes. The vault password never enters PowerShell.
$ErrorActionPreference = 'Stop'
$key = $null
$rsa = $null
$secret = $null
$stage = 10
try {
    $request = [Console]::In.ReadToEnd().Split(':')
    if ($request.Length -ne 2 -or $request[0] -notin 'bind', 'unlock') { exit 1 }
    $bind = $request[0] -eq 'bind'
    $bytes = [Convert]::FromBase64String($request[1])
    if (($bind -and $bytes.Length -ne 32) -or (!$bind -and $bytes.Length -ne 256)) { exit 1 }

    $stage = 11
    $provider = [CngProvider]::new('Microsoft Passport Key Storage Provider')
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $name = $sid + '//MeldEncrypt/Personal/VaultUnlockV1'
    $options = [CngPropertyOptions]::None
    $required = [BitConverter]::GetBytes([int]1)

    # One OS-managed key per Windows account. Only a binding can create it.
    if ($bind -and ![CngKey]::Exists($name, $provider)) {
        $creation = [CngKeyCreationParameters]::new()
        $creation.Provider = $provider
        $creation.KeyUsage = [CngKeyUsages]::Decryption
        $creation.Parameters.Add([CngProperty]::new('Length', [BitConverter]::GetBytes([int]2048), $options))
        $creation.Parameters.Add([CngProperty]::new('NgcCacheType', $required, $options))
        $key = [CngKey]::Create([CngAlgorithm]::Rsa, $name, $creation)
    } else {
        $key = [CngKey]::Open($name, $provider)
    }

    $stage = 12
    # Fail closed if the provider cannot enforce a gesture for private-key use.
    $policy = $key.GetProperty('NgcCacheType', $options).GetValue()
    if ([BitConverter]::ToInt32($policy, 0) -ne 1 -or $key.KeyUsage -ne [CngKeyUsages]::Decryption -or $key.ExportPolicy -ne [CngExportPolicies]::None) { exit $stage }
    $key.SetProperty([CngProperty]::new('PinCacheIsGestureRequired', $required, $options))
    $reason = [Text.Encoding]::Unicode.GetBytes('Obsidian - Meld Encrypt (Personal)' + [char]0)
    $key.SetProperty([CngProperty]::new('Use Context', $reason, $options))

    $stage = 13
    $rsa = [RSACng]::new($key)
    $padding = [RSAEncryptionPadding]::OaepSHA256
    $wrapped = $bytes
    if ($bind) { $wrapped = $rsa.Encrypt($bytes, $padding) }
    # Also prove the newly enrolled key works before committing any credential.
    $stage = 14
    $secret = $rsa.Decrypt($wrapped, $padding)
    if ($secret.Length -ne 32) { exit $stage }
    if ($bind) {
        if ([Convert]::ToBase64String($secret) -cne $request[1]) { exit $stage }
        [Console]::Out.Write([Convert]::ToBase64String($wrapped))
    } else {
        [Console]::Out.Write([Convert]::ToBase64String($secret))
    }
} catch {
    exit $stage
} finally {
    if ($null -ne $secret) { [Array]::Clear($secret, 0, $secret.Length) }
    if ($null -ne $rsa) { $rsa.Dispose() }
    if ($null -ne $key) { $key.Dispose() }
}

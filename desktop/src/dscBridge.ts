import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  DesktopPKCS11DriverInfo,
  DesktopPKCS11IdentityRaw,
  DesktopPKCS11SignRequest,
  DesktopPKCS11SignResult,
  DesktopTSARequest,
  DesktopTSAResult,
  DesktopWindowsCertIdentityRaw,
  DesktopWindowsSignRequest,
  DesktopWindowsSignResult,
} from './types';

function execFileAsync(
  command: string,
  args: string[],
  options?: { input?: string; timeoutMs?: number; maxBuffer?: number }
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        timeout: options?.timeoutMs ?? 60_000,
        maxBuffer: options?.maxBuffer ?? 32 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === 'number'
          ? Number((err as { code?: number }).code)
          : err
            ? 1
            : 0;
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code });
      }
    );
    if (options?.input !== undefined && child.stdin) {
      child.stdin.write(options.input);
      child.stdin.end();
    }
  });
}

// MARK: - 1. Discover Installed PKCS#11 DSC Token Drivers (Linux, Windows fallback, macOS)

export function discoverDesktopPKCS11Drivers(customPath?: string): DesktopPKCS11DriverInfo[] {
  const candidates: Array<{ name: string; path: string }> = [];
  if (customPath?.trim()) {
    candidates.push({ name: 'Custom DSC Driver', path: customPath.trim() });
  }

  if (process.platform === 'linux') {
    candidates.push(
      // ProxKey (WatchData)
      { name: 'ProxKey (WatchData)', path: '/usr/lib/libwdpkcs.so' },
      { name: 'ProxKey (WatchData)', path: '/usr/lib/x86_64-linux-gnu/libwdpkcs.so' },
      { name: 'ProxKey (WatchData)', path: '/usr/lib64/libwdpkcs.so' },
      { name: 'ProxKey (WatchData)', path: '/usr/local/lib/libwdpkcs.so' },
      // ePass 2003 Auto (Feitian / HyperPKI)
      { name: 'ePass 2003 (Feitian/HyperPKI)', path: '/usr/lib/libcastle.so.1.0.0' },
      { name: 'ePass 2003 (Feitian/HyperPKI)', path: '/usr/lib/libcastle.so' },
      { name: 'ePass 2003 (Feitian/HyperPKI)', path: '/usr/lib/x86_64-linux-gnu/libcastle.so.1.0.0' },
      { name: 'ePass 2003 (Feitian/HyperPKI)', path: '/usr/lib/libeps2003csp11.so' },
      { name: 'ePass 2003 (HyperPKI)', path: '/usr/lib/libhyp2003csp11.so' },
      // SafeNet eToken
      { name: 'SafeNet eToken', path: '/usr/lib/libeToken.so' },
      { name: 'SafeNet eToken', path: '/usr/lib64/libeToken.so' },
      // OpenSC & p11-kit
      { name: 'OpenSC PKCS#11', path: '/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so' },
      { name: 'OpenSC PKCS#11', path: '/usr/lib/aarch64-linux-gnu/opensc-pkcs11.so' },
      { name: 'OpenSC PKCS#11', path: '/usr/lib64/opensc-pkcs11.so' },
      { name: 'OpenSC PKCS#11', path: '/usr/lib/opensc-pkcs11.so' },
      { name: 'p11-kit Proxy', path: '/usr/lib/x86_64-linux-gnu/pkcs11/p11-kit-proxy.so' },
      { name: 'p11-kit Proxy', path: '/usr/lib64/pkcs11/p11-kit-proxy.so' }
    );
  } else if (process.platform === 'win32') {
    const sys32 = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32') : 'C:\\Windows\\System32';
    candidates.push(
      { name: 'ProxKey (WatchData)', path: join(sys32, 'Watchdata', 'Watchdata Brazil CSP v1.0', 'WDPKCS.dll') },
      { name: 'ProxKey (WatchData)', path: join(sys32, 'wdpkcs.dll') },
      { name: 'ePass 2003 (Feitian)', path: join(sys32, 'eps2003csp11v2.dll') },
      { name: 'ePass 2003 (Feitian)', path: join(sys32, 'eps2003csp11.dll') },
      { name: 'ePass 2003 (HyperPKI)', path: join(sys32, 'hyp2003csp11.dll') },
      { name: 'SafeNet eToken', path: join(sys32, 'eTPKCS11.dll') },
      { name: 'OpenSC PKCS#11', path: 'C:\\Program Files\\OpenSC Project\\OpenSC\\pkcs11\\opensc-pkcs11.dll' }
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      { name: 'ProxKey (WatchData)', path: '/usr/local/lib/libwdpkcs.dylib' },
      { name: 'ePass 2003 (Feitian/HyperPKI)', path: '/usr/local/lib/libcastle.1.0.0.dylib' },
      { name: 'SafeNet eToken', path: '/usr/local/lib/libeToken.dylib' },
      { name: 'OpenSC PKCS#11', path: '/Library/OpenSC/lib/opensc-pkcs11.so' },
      { name: 'OpenSC PKCS#11 (Homebrew)', path: '/opt/homebrew/lib/opensc-pkcs11.so' }
    );
  }

  const seen = new Set<string>();
  const found: DesktopPKCS11DriverInfo[] = [];
  for (const c of candidates) {
    if (seen.has(c.path)) continue;
    try {
      if (existsSync(c.path)) {
        seen.add(c.path);
        found.push(c);
      }
    } catch {
      // ignore inaccessible paths
    }
  }
  return found;
}

// MARK: - 2. Windows Personal Certificate Store (CryptoAPI / CNG — ProxKey, ePass 2003, SafeNet)

const PS_LIST_WIN_CERTS = `
$ErrorActionPreference = 'Stop'
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store("My", "CurrentUser")
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
$results = @()
try {
  foreach ($cert in $store.Certificates) {
    if (-not $cert.HasPrivateKey) { continue }
    $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
    $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
    [void]$chain.Build($cert)
    $chainB64 = @()
    foreach ($el in $chain.ChainElements) {
      $chainB64 += [Convert]::ToBase64String($el.Certificate.RawData)
    }
    if ($chainB64.Count -eq 0) {
      $chainB64 = @([Convert]::ToBase64String($cert.RawData))
    }
    $results += [PSCustomObject]@{
      thumbprint = $cert.Thumbprint
      friendlyName = $cert.FriendlyName
      certBase64 = [Convert]::ToBase64String($cert.RawData)
      chainBase64 = $chainB64
    }
  }
} finally {
  $store.Close()
}
ConvertTo-Json -InputObject @($results) -Depth 4 -Compress
`;

export async function listWindowsCertStoreIdentities(): Promise<DesktopWindowsCertIdentityRaw[]> {
  if (process.platform !== 'win32') return [];
  const res = await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    PS_LIST_WIN_CERTS,
  ]);
  if (res.code !== 0 || !res.stdout.trim()) return [];
  try {
    const parsed = JSON.parse(res.stdout.trim());
    return Array.isArray(parsed) ? (parsed as DesktopWindowsCertIdentityRaw[]) : [];
  } catch {
    return [];
  }
}

export async function signWithWindowsCertStore(
  req: DesktopWindowsSignRequest
): Promise<DesktopWindowsSignResult> {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Windows Certificate Store is only available on Windows.' };
  }

  const workDir = join(tmpdir(), `tissuebox-win-sign-${Date.now()}-${randomBytes(4).toString('hex')}`);
  mkdirSync(workDir, { recursive: true });
  const contentPath = join(workDir, 'content.bin');
  const outCmsPath = join(workDir, 'sig.cms');

  const cleanup = () => {
    for (const f of [contentPath, outCmsPath]) {
      try {
        if (existsSync(f)) unlinkSync(f);
      } catch {
        // ignore
      }
    }
  };

  try {
    writeFileSync(contentPath, Buffer.from(req.contentBase64, 'base64'));
    const safeThumb = req.thumbprint.replace(/[^0-9a-fA-F]/g, '');

    const psSign = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store("My", "CurrentUser")
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadOnly)
try {
  $matches = $store.Certificates.Find([System.Security.Cryptography.X509Certificates.X509FindType]::FindByThumbprint, "${safeThumb}", $false)
  if ($matches.Count -eq 0) { throw "Selected certificate was not found in Windows Certificate Store. Ensure your DSC USB token is plugged in." }
  $cert = $matches[0]
  $bytes = [System.IO.File]::ReadAllBytes($env:TB_CONTENT_PATH)
  $ci = New-Object System.Security.Cryptography.Pkcs.ContentInfo(,$bytes)
  $cms = New-Object System.Security.Cryptography.Pkcs.SignedCms($ci, $true)
  $signer = New-Object System.Security.Cryptography.Pkcs.CmsSigner($cert)
  $signer.DigestAlgorithm = New-Object System.Security.Cryptography.Oid("2.16.840.1.101.3.4.2.1")
  $signer.IncludeOption = [System.Security.Cryptography.X509Certificates.X509IncludeOption]::WholeChain
  $signer.SignedAttributes.Add((New-Object System.Security.Cryptography.Pkcs.Pkcs9SigningTime([DateTime]::UtcNow)))
  $cms.ComputeSignature($signer, $false)
  $encoded = $cms.Encode()
  [System.IO.File]::WriteAllBytes($env:TB_OUT_CMS_PATH, $encoded)
  Write-Output "OK"
} finally {
  $store.Close()
}
`;

    const res = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psSign],
        {
          timeout: 120_000,
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          env: {
            ...process.env,
            TB_CONTENT_PATH: contentPath,
            TB_OUT_CMS_PATH: outCmsPath,
          },
        },
        (err, stdout, stderr) => {
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            code: err ? 1 : 0,
          });
        }
      );
    });

    if (res.code !== 0 || !existsSync(outCmsPath)) {
      const msg = (res.stderr || res.stdout || 'Windows DSC signing failed or was cancelled.').trim();
      cleanup();
      return { ok: false, error: msg };
    }

    const { readFileSync } = await import('node:fs');
    const cmsBytes = readFileSync(outCmsPath);
    cleanup();
    return { ok: true, cmsBase64: cmsBytes.toString('base64') };
  } catch (err) {
    cleanup();
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// MARK: - 3. Cross-Platform PKCS#11 Bridge (Linux / macOS / Windows Fallback via Python3 ctypes)

const PY_PKCS11_BRIDGE = `
import base64, ctypes, hashlib, json, sys

class CK_ATTRIBUTE(ctypes.Structure):
    _fields_ = [("type", ctypes.c_ulong), ("pValue", ctypes.c_void_p), ("ulValueLen", ctypes.c_ulong)]

class CK_MECHANISM(ctypes.Structure):
    _fields_ = [("mechanism", ctypes.c_ulong), ("pParameter", ctypes.c_void_p), ("ulParameterLen", ctypes.c_ulong)]

def run():
    req = json.loads(sys.stdin.read())
    lib = ctypes.CDLL(req["libraryPath"])
    lib.C_Initialize.argtypes = [ctypes.c_void_p]; lib.C_Initialize.restype = ctypes.c_ulong
    lib.C_Finalize.argtypes = [ctypes.c_void_p]; lib.C_Finalize.restype = ctypes.c_ulong
    lib.C_GetSlotList.argtypes = [ctypes.c_ubyte, ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong)]; lib.C_GetSlotList.restype = ctypes.c_ulong
    lib.C_GetTokenInfo.argtypes = [ctypes.c_ulong, ctypes.c_void_p]; lib.C_GetTokenInfo.restype = ctypes.c_ulong
    lib.C_OpenSession.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]; lib.C_OpenSession.restype = ctypes.c_ulong
    lib.C_CloseSession.argtypes = [ctypes.c_ulong]; lib.C_CloseSession.restype = ctypes.c_ulong
    lib.C_Login.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.c_char_p, ctypes.c_ulong]; lib.C_Login.restype = ctypes.c_ulong
    lib.C_Logout.argtypes = [ctypes.c_ulong]; lib.C_Logout.restype = ctypes.c_ulong
    lib.C_FindObjectsInit.argtypes = [ctypes.c_ulong, ctypes.POINTER(CK_ATTRIBUTE), ctypes.c_ulong]; lib.C_FindObjectsInit.restype = ctypes.c_ulong
    lib.C_FindObjects.argtypes = [ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong), ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong)]; lib.C_FindObjects.restype = ctypes.c_ulong
    lib.C_FindObjectsFinal.argtypes = [ctypes.c_ulong]; lib.C_FindObjectsFinal.restype = ctypes.c_ulong
    lib.C_GetAttributeValue.argtypes = [ctypes.c_ulong, ctypes.c_ulong, ctypes.POINTER(CK_ATTRIBUTE), ctypes.c_ulong]; lib.C_GetAttributeValue.restype = ctypes.c_ulong
    lib.C_SignInit.argtypes = [ctypes.c_ulong, ctypes.POINTER(CK_MECHANISM), ctypes.c_ulong]; lib.C_SignInit.restype = ctypes.c_ulong
    lib.C_Sign.argtypes = [ctypes.c_ulong, ctypes.c_char_p, ctypes.c_ulong, ctypes.c_char_p, ctypes.POINTER(ctypes.c_ulong)]; lib.C_Sign.restype = ctypes.c_ulong

    rv = lib.C_Initialize(None)
    if rv not in (0, 0x191):
        print(json.dumps({"error": f"C_Initialize failed: 0x{rv:x}"})); return
    try:
        action = req["action"]
        if action == "list":
            cnt = ctypes.c_ulong(0)
            if lib.C_GetSlotList(1, None, ctypes.byref(cnt)) != 0 or cnt.value == 0:
                print(json.dumps({"items": []})); return
            slots = (ctypes.c_ulong * cnt.value)()
            lib.C_GetSlotList(1, slots, ctypes.byref(cnt))
            out = []
            for i in range(cnt.value):
                slot = slots[i]
                tbuf = ctypes.create_string_buffer(512)
                label = "DSC USB Token"
                if lib.C_GetTokenInfo(slot, tbuf) == 0:
                    label = tbuf.raw[:32].decode("utf-8", "ignore").strip() or label
                sess = ctypes.c_ulong(0)
                if lib.C_OpenSession(slot, 4, None, None, ctypes.byref(sess)) != 0:
                    continue
                logged = False
                try:
                    pin = req.get("pin") or ""
                    if pin:
                        pb = pin.encode("utf-8")
                        lrv = lib.C_Login(sess, 1, pb, len(pb))
                        if lrv == 0xA0:
                            print(json.dumps({"error": "Incorrect DSC USB token PIN."})); return
                        if lrv == 0xA4:
                            print(json.dumps({"error": "DSC USB token PIN is locked."})); return
                        if lrv == 0: logged = True
                    cval = ctypes.c_ulong(1)
                    tmpl = (CK_ATTRIBUTE * 1)(CK_ATTRIBUTE(0, ctypes.byref(cval), ctypes.sizeof(cval)))
                    if lib.C_FindObjectsInit(sess, tmpl, 1) == 0:
                        objs = (ctypes.c_ulong * 64)(); fcnt = ctypes.c_ulong(0)
                        lib.C_FindObjects(sess, objs, 64, ctypes.byref(fcnt))
                        lib.C_FindObjectsFinal(sess)
                        for j in range(fcnt.value):
                            h = objs[j]
                            a1 = CK_ATTRIBUTE(0x11, None, 0)
                            if lib.C_GetAttributeValue(sess, h, ctypes.byref(a1), 1) != 0 or a1.ulValueLen == 0:
                                continue
                            vbuf = ctypes.create_string_buffer(a1.ulValueLen)
                            a1.pValue = ctypes.cast(vbuf, ctypes.c_void_p)
                            if lib.C_GetAttributeValue(sess, h, ctypes.byref(a1), 1) != 0:
                                continue
                            idhex = ""
                            a2 = CK_ATTRIBUTE(0x102, None, 0)
                            if lib.C_GetAttributeValue(sess, h, ctypes.byref(a2), 1) == 0 and a2.ulValueLen > 0:
                                ibuf = ctypes.create_string_buffer(a2.ulValueLen)
                                a2.pValue = ctypes.cast(ibuf, ctypes.c_void_p)
                                if lib.C_GetAttributeValue(sess, h, ctypes.byref(a2), 1) == 0:
                                    idhex = ibuf.raw.hex()
                            out.append({"slotID": int(slot), "tokenLabel": label, "objectIDHex": idhex, "certBase64": base64.b64encode(vbuf.raw).decode("ascii")})
                finally:
                    if logged: lib.C_Logout(sess)
                    lib.C_CloseSession(sess)
            print(json.dumps({"items": out}))
        elif action == "sign":
            slot = int(req["slotID"])
            sess = ctypes.c_ulong(0)
            if lib.C_OpenSession(slot, 4, None, None, ctypes.byref(sess)) != 0:
                print(json.dumps({"error": "Failed to open session on DSC USB token."})); return
            try:
                pb = req["pin"].encode("utf-8")
                lrv = lib.C_Login(sess, 1, pb, len(pb))
                if lrv == 0xA0:
                    print(json.dumps({"error": "Incorrect DSC USB token PIN."})); return
                if lrv == 0xA4:
                    print(json.dumps({"error": "DSC USB token PIN is locked."})); return
                if lrv not in (0, 0x100):
                    print(json.dumps({"error": f"DSC token login failed (0x{lrv:x})."})); return
                cval = ctypes.c_ulong(3)
                idbytes = bytes.fromhex(req.get("objectIDHex", ""))
                keys = []
                if idbytes:
                    ib = ctypes.create_string_buffer(idbytes, len(idbytes))
                    t2 = (CK_ATTRIBUTE * 2)(CK_ATTRIBUTE(0, ctypes.byref(cval), ctypes.sizeof(cval)), CK_ATTRIBUTE(0x102, ctypes.cast(ib, ctypes.c_void_p), len(idbytes)))
                    if lib.C_FindObjectsInit(sess, t2, 2) == 0:
                        objs = (ctypes.c_ulong * 8)(); fcnt = ctypes.c_ulong(0)
                        lib.C_FindObjects(sess, objs, 8, ctypes.byref(fcnt))
                        lib.C_FindObjectsFinal(sess)
                        keys = [objs[k] for k in range(fcnt.value)]
                if not keys:
                    t1 = (CK_ATTRIBUTE * 1)(CK_ATTRIBUTE(0, ctypes.byref(cval), ctypes.sizeof(cval)))
                    if lib.C_FindObjectsInit(sess, t1, 1) == 0:
                        objs = (ctypes.c_ulong * 8)(); fcnt = ctypes.c_ulong(0)
                        lib.C_FindObjects(sess, objs, 8, ctypes.byref(fcnt))
                        lib.C_FindObjectsFinal(sess)
                        keys = [objs[k] for k in range(fcnt.value)]
                if not keys:
                    print(json.dumps({"error": "Matching private key not found on DSC token."})); return
                kh = keys[0]
                msg = base64.b64decode(req["messageBase64"])
                is_ec = bool(req.get("isEC"))
                attempts = [(0x1044, msg), (0x1041, hashlib.sha256(msg).digest())] if is_ec else [
                    (0x40, msg),
                    (0x01, bytes.fromhex("3031300d060960864801650304020105000420") + hashlib.sha256(msg).digest()),
                ]
                for mech_id, payload in attempts:
                    m = CK_MECHANISM(mech_id, None, 0)
                    if lib.C_SignInit(sess, ctypes.byref(m), kh) != 0:
                        continue
                    slen = ctypes.c_ulong(0)
                    if lib.C_Sign(sess, payload, len(payload), None, ctypes.byref(slen)) != 0 or slen.value == 0:
                        continue
                    sbuf = ctypes.create_string_buffer(slen.value)
                    if lib.C_Sign(sess, payload, len(payload), sbuf, ctypes.byref(slen)) == 0:
                        print(json.dumps({"signatureBase64": base64.b64encode(sbuf.raw[:slen.value]).decode("ascii")}))
                        return
                print(json.dumps({"error": "Token rejected signing mechanism."}))
            finally:
                lib.C_Logout(sess)
                lib.C_CloseSession(sess)
    finally:
        lib.C_Finalize(None)

if __name__ == "__main__":
    try:
        run()
    except Exception as e:
        print(json.dumps({"error": str(e)}))
`;

export async function listDesktopPKCS11Identities(
  customDriverPath?: string,
  pin?: string
): Promise<{ items: DesktopPKCS11IdentityRaw[]; error?: string }> {
  const drivers = discoverDesktopPKCS11Drivers(customDriverPath);
  if (drivers.length === 0) return { items: [] };

  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const all: DesktopPKCS11IdentityRaw[] = [];
  let lastError: string | undefined;

  for (const drv of drivers) {
    const res = await execFileAsync(pyCmd, ['-c', PY_PKCS11_BRIDGE], {
      input: JSON.stringify({ action: 'list', libraryPath: drv.path, pin: pin ?? '' }),
      timeoutMs: 30_000,
    });
    if (!res.stdout.trim()) continue;
    try {
      const parsed = JSON.parse(res.stdout.trim()) as {
        items?: Array<{ slotID: number; tokenLabel: string; objectIDHex: string; certBase64: string }>;
        error?: string;
      };
      if (parsed.error) {
        lastError = parsed.error;
        continue;
      }
      if (Array.isArray(parsed.items)) {
        for (const item of parsed.items) {
          all.push({
            libraryPath: drv.path,
            driverName: drv.name,
            slotID: item.slotID,
            tokenLabel: item.tokenLabel || drv.name,
            objectIDHex: item.objectIDHex,
            certBase64: item.certBase64,
          });
        }
      }
    } catch {
      // ignore unparseable stdout
    }
  }

  return all.length > 0 ? { items: all } : { items: [], error: lastError };
}

export async function signWithDesktopPKCS11(
  req: DesktopPKCS11SignRequest
): Promise<DesktopPKCS11SignResult> {
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const res = await execFileAsync(pyCmd, ['-c', PY_PKCS11_BRIDGE], {
    input: JSON.stringify({
      action: 'sign',
      libraryPath: req.libraryPath,
      slotID: req.slotID,
      objectIDHex: req.objectIDHex,
      pin: req.pin,
      messageBase64: req.messageBase64,
      isEC: req.isEC,
    }),
    timeoutMs: 60_000,
  });

  try {
    const parsed = JSON.parse(res.stdout.trim()) as { signatureBase64?: string; error?: string };
    if (parsed.error || !parsed.signatureBase64) {
      return { ok: false, error: parsed.error || 'PKCS#11 signing failed.' };
    }
    let tsaTokenBase64: string | undefined;
    if (req.tsaURL?.trim()) {
      const tsRes = await requestRFC3161TimestampMain({
        signatureBase64: parsed.signatureBase64,
        tsaURL: req.tsaURL.trim(),
      });
      if (!tsRes.ok || !tsRes.tsaTokenBase64) {
        return { ok: false, error: tsRes.error || 'RFC 3161 TSA timestamping failed.' };
      }
      tsaTokenBase64 = tsRes.tsaTokenBase64;
    }
    return { ok: true, signatureBase64: parsed.signatureBase64, tsaTokenBase64 };
  } catch {
    return {
      ok: false,
      error: res.stderr.trim() || 'Could not execute PKCS#11 bridge. Ensure Python 3 is installed.',
    };
  }
}

// MARK: - 4. OS System Trust Store Verification (Windows X509Chain / Linux OpenSSL System CAs)

export async function verifyCertificateChainWithOS(
  chainDerBase64: string[]
): Promise<{ trusted: boolean }> {
  if (!Array.isArray(chainDerBase64) || chainDerBase64.length === 0) {
    return { trusted: false };
  }

  if (process.platform === 'win32') {
    const psVerify = `
$ErrorActionPreference = 'Stop'
$items = ($env:TB_CHAIN_JSON | ConvertFrom-Json)
$leaf = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(,[Convert]::FromBase64String($items[0]))
$chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
$chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
for ($i = 1; $i -lt $items.Count; $i++) {
  $extra = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2(,[Convert]::FromBase64String($items[$i]))
  [void]$chain.ChainPolicy.ExtraStore.Add($extra)
}
$ok = $chain.Build($leaf)
if ($ok) { Write-Output "TRUSTED" } else { Write-Output "UNTRUSTED" }
`;
    const res = await new Promise<{ stdout: string }>((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psVerify],
        {
          timeout: 15_000,
          windowsHide: true,
          env: { ...process.env, TB_CHAIN_JSON: JSON.stringify(chainDerBase64) },
        },
        (_err, stdout) => resolve({ stdout: String(stdout ?? '') })
      );
    });
    return { trusted: res.stdout.trim() === 'TRUSTED' };
  }

  // Linux / macOS: write PEMs to temp files and verify with system OpenSSL trust store
  const workDir = join(tmpdir(), `tissuebox-os-verify-${Date.now()}-${randomBytes(4).toString('hex')}`);
  mkdirSync(workDir, { recursive: true });
  const leafPem = join(workDir, 'leaf.pem');
  const untrustedPem = join(workDir, 'untrusted.pem');
  const toPem = (b64: string) =>
    `-----BEGIN CERTIFICATE-----\n${b64.replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n`;

  try {
    writeFileSync(leafPem, toPem(chainDerBase64[0]), 'utf8');
    const args = ['verify'];
    if (chainDerBase64.length > 1) {
      writeFileSync(untrustedPem, chainDerBase64.slice(1).map(toPem).join('\n'), 'utf8');
      args.push('-untrusted', untrustedPem);
    }
    args.push(leafPem);
    const res = await execFileAsync('openssl', args, { timeoutMs: 10_000 });
    return { trusted: res.code === 0 && res.stdout.includes(': OK') };
  } catch {
    return { trusted: false };
  } finally {
    for (const f of [leafPem, untrustedPem]) {
      try {
        if (existsSync(f)) unlinkSync(f);
      } catch {
        // ignore
      }
    }
  }
}

// MARK: - 5. Optional RFC 3161 TSA Client (Runs in Main Process — Sends ONLY 32-byte Signature Hash)

function derLen(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  let v = n;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
}

export async function requestRFC3161TimestampMain(req: DesktopTSARequest): Promise<DesktopTSAResult> {
  try {
    const parsedUrl = new URL(req.tsaURL);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { ok: false, error: 'TSA URL must use http:// or https://.' };
    }
    const sigBytes = Buffer.from(req.signatureBase64, 'base64');
    const hash = createHash('sha256').update(sigBytes).digest();

    // SHA-256 AlgorithmIdentifier: 30 0d 06 09 60 86 48 01 65 03 04 02 01 05 00
    const sha256Alg = Buffer.from('300d06096086480165030402010500', 'hex');
    const msgImprint = derTag(0x30, Buffer.concat([sha256Alg, derTag(0x04, hash)]));
    let nonceRaw = randomBytes(8);
    if (nonceRaw[0] & 0x80) nonceRaw = Buffer.concat([Buffer.from([0x00]), nonceRaw]);
    const tsReq = derTag(
      0x30,
      Buffer.concat([
        Buffer.from([0x02, 0x01, 0x01]), // version = 1
        msgImprint,
        derTag(0x02, nonceRaw),
        Buffer.from([0x01, 0x01, 0xff]), // certReq = TRUE
      ])
    );

    const response = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/timestamp-query' },
      body: new Uint8Array(tsReq),
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      return { ok: false, error: `Timestamp server returned HTTP ${response.status}.` };
    }

    const respBuf = Buffer.from(await response.arrayBuffer());
    // Unwrap outer TimeStampResp SEQUENCE { statusInfo SEQUENCE, timeStampToken ContentInfo }
    if (respBuf.length < 16 || respBuf[0] !== 0x30) {
      return { ok: false, error: 'Invalid RFC 3161 response from TSA.' };
    }
    let pos = 1;
    if (respBuf[pos] & 0x80) {
      pos += 1 + (respBuf[pos] & 0x7f);
    } else {
      pos += 1;
    }
    // Skip statusInfo SEQUENCE
    if (respBuf[pos] !== 0x30) {
      return { ok: false, error: 'Missing PKIStatusInfo in TSA response.' };
    }
    pos += 1;
    let statusLen = respBuf[pos++];
    if (statusLen & 0x80) {
      const nb = statusLen & 0x7f;
      statusLen = 0;
      for (let i = 0; i < nb; i++) statusLen = (statusLen << 8) | respBuf[pos++];
    }
    const tokenStart = pos + statusLen;
    if (tokenStart >= respBuf.length || respBuf[tokenStart] !== 0x30) {
      return { ok: false, error: 'TSA server rejected timestamp request (no TimeStampToken returned).' };
    }
    const tokenDER = respBuf.subarray(tokenStart);
    return { ok: true, tsaTokenBase64: tokenDER.toString('base64') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isIP } from 'node:net';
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

const STRICT_BASE64_RE = /^[A-Za-z0-9+/=\r\n]+$/;
const MAX_SIGN_BASE64_CHARS = 32 * 1024 * 1024;
const MAX_CERT_BASE64_CHARS = 256 * 1024;
const MAX_CERT_CHAIN_LEN = 16;
const MAX_TSA_RESPONSE_BYTES = 64 * 1024;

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
    try {
      if (!existsSync(c.path)) continue;
      const canonical = realpathSync(c.path);
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      found.push({ name: c.name, path: canonical });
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
  if (
    !req ||
    typeof req !== 'object' ||
    typeof req.thumbprint !== 'string' ||
    !req.thumbprint.trim() ||
    typeof req.contentBase64 !== 'string' ||
    req.contentBase64.length === 0 ||
    req.contentBase64.length > MAX_SIGN_BASE64_CHARS ||
    !STRICT_BASE64_RE.test(req.contentBase64)
  ) {
    return { ok: false, error: 'Invalid Windows Certificate Store signing request.' };
  }

  const workDir = mkdtempSync(join(tmpdir(), 'cafescribble-dsc-'));
  try {
    chmodSync(workDir, 0o700);
  } catch {
    // ignore chmod unsupported edge cases on Windows
  }
  const contentPath = join(workDir, 'content.bin');
  const outCmsPath = join(workDir, 'sig.cms');

  try {
    writeFileSync(contentPath, Buffer.from(req.contentBase64, 'base64'), { mode: 0o600 });
    const safeThumb = req.thumbprint.replace(/[^0-9a-fA-F]/g, '');
    if (!safeThumb) {
      return { ok: false, error: 'Invalid certificate thumbprint.' };
    }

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
      return { ok: false, error: msg };
    }

    const cmsBytes = readFileSync(outCmsPath);
    return { ok: true, cmsBase64: cmsBytes.toString('base64') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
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
  if (
    !req ||
    typeof req !== 'object' ||
    typeof req.libraryPath !== 'string' ||
    !req.libraryPath.trim() ||
    typeof req.slotID !== 'number' ||
    !Number.isInteger(req.slotID) ||
    req.slotID < 0 ||
    typeof req.objectIDHex !== 'string' ||
    req.objectIDHex.length > 512 ||
    req.objectIDHex.length % 2 !== 0 ||
    !/^[0-9a-fA-F]*$/.test(req.objectIDHex) ||
    typeof req.pin !== 'string' ||
    req.pin.length > 256 ||
    typeof req.messageBase64 !== 'string' ||
    req.messageBase64.length === 0 ||
    req.messageBase64.length > MAX_SIGN_BASE64_CHARS ||
    !STRICT_BASE64_RE.test(req.messageBase64) ||
    typeof req.isEC !== 'boolean' ||
    (req.tsaURL !== undefined && typeof req.tsaURL !== 'string')
  ) {
    return { ok: false, error: 'Invalid PKCS#11 signing request.' };
  }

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
  if (
    !Array.isArray(chainDerBase64) ||
    chainDerBase64.length === 0 ||
    chainDerBase64.length > MAX_CERT_CHAIN_LEN
  ) {
    return { trusted: false };
  }
  for (const certB64 of chainDerBase64) {
    if (
      typeof certB64 !== 'string' ||
      certB64.trim().length === 0 ||
      certB64.length > MAX_CERT_BASE64_CHARS ||
      !STRICT_BASE64_RE.test(certB64)
    ) {
      return { trusted: false };
    }
  }
  const normalizedChain = chainDerBase64.map((c) => c.replace(/\s+/g, ''));

  const workDir = mkdtempSync(join(tmpdir(), 'cafescribble-dsc-'));
  try {
    chmodSync(workDir, 0o700);
  } catch {
    // ignore chmod unsupported edge cases on Windows
  }

  try {
    if (process.platform === 'win32') {
      const chainJsonPath = join(workDir, 'chain.json');
      writeFileSync(chainJsonPath, JSON.stringify(normalizedChain), {
        encoding: 'utf8',
        mode: 0o600,
      });
      const psVerify = `
$ErrorActionPreference = 'Stop'
$items = ([System.IO.File]::ReadAllText($env:TB_CHAIN_PATH) | ConvertFrom-Json)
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
            env: { ...process.env, TB_CHAIN_PATH: chainJsonPath },
          },
          (_err, stdout) => resolve({ stdout: String(stdout ?? '') })
        );
      });
      return { trusted: res.stdout.trim() === 'TRUSTED' };
    }

    // Linux / macOS: write PEMs to 0o700 temp directory and verify with system OpenSSL trust store
    const leafPem = join(workDir, 'leaf.pem');
    const untrustedPem = join(workDir, 'untrusted.pem');
    const toPem = (b64: string) =>
      `-----BEGIN CERTIFICATE-----\n${b64.replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n`;

    writeFileSync(leafPem, toPem(normalizedChain[0]), { encoding: 'utf8', mode: 0o600 });
    const args = ['verify'];
    if (normalizedChain.length > 1) {
      writeFileSync(untrustedPem, normalizedChain.slice(1).map(toPem).join('\n'), {
        encoding: 'utf8',
        mode: 0o600,
      });
      args.push('-untrusted', untrustedPem);
    }
    args.push(leafPem);
    const res = await execFileAsync('openssl', args, { timeoutMs: 10_000 });
    return { trusted: res.code === 0 && res.stdout.includes(': OK') };
  } catch {
    return { trusted: false };
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  }
}

// MARK: - 5. Optional RFC 3161 TSA Client (Runs in Main Process — Sends ONLY 32-byte Signature Hash)

function isDisallowedIPv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && (b & 0xc0) === 64) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && (b & 0xf0) === 16) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIPv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIPv6Words(rawIp: string): Uint16Array | null {
  const ip = rawIp.split('%')[0];
  const dblParts = ip.split('::');
  if (dblParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIPv4Octets(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(dblParts[0]);
  if (!left) return null;

  if (dblParts.length === 1) {
    if (left.length !== 8) return null;
    return Uint16Array.from(left);
  }

  const right = parseSide(dblParts[1]);
  if (!right) return null;
  const fillCount = 8 - (left.length + right.length);
  if (fillCount < 1) return null;
  const words = new Uint16Array(8);
  for (let i = 0; i < left.length; i++) words[i] = left[i];
  for (let i = 0; i < right.length; i++) words[left.length + fillCount + i] = right[i];
  return words;
}

function isDisallowedTsaIp(rawAddress: string): boolean {
  const cleaned = rawAddress.split('%')[0].trim();
  const ver = isIP(cleaned);
  if (ver === 4) {
    const octets = parseIPv4Octets(cleaned);
    return !octets || isDisallowedIPv4(octets);
  }
  if (ver === 6) {
    const w = parseIPv6Words(cleaned);
    if (!w) return true;
    // Unspecified :: or loopback ::1
    const firstSevenZero =
      w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0 && w[6] === 0;
    if (firstSevenZero && (w[7] === 0 || w[7] === 1)) return true;
    // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, or Well-Known NAT64 64:ff9b::/96
    const firstFiveZero = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0;
    const isV4MappedOrCompat = firstFiveZero && (w[5] === 0xffff || w[5] === 0);
    const isNat64 = w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0;
    if (isV4MappedOrCompat || isNat64) {
      const embedded: [number, number, number, number] = [
        (w[6] >>> 8) & 0xff,
        w[6] & 0xff,
        (w[7] >>> 8) & 0xff,
        w[7] & 0xff,
      ];
      return isDisallowedIPv4(embedded);
    }
    if ((w[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((w[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((w[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((w[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (w[0] === 0x2001 && w[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    return false;
  }
  return true;
}

async function assertPublicHttpsTsaUrl(rawUrl: string): Promise<URL> {
  const parsedUrl = new URL(rawUrl);
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('TSA URL must use https://.');
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('TSA URL must not contain embedded credentials.');
  }
  const rawHost = parsedUrl.hostname.startsWith('[') && parsedUrl.hostname.endsWith(']')
    ? parsedUrl.hostname.slice(1, -1)
    : parsedUrl.hostname;
  const lowerHost = rawHost.toLowerCase();
  if (
    !lowerHost ||
    lowerHost === 'localhost' ||
    lowerHost.endsWith('.localhost') ||
    lowerHost.endsWith('.local')
  ) {
    throw new Error('TSA URL host is not permitted.');
  }
  if (rawHost.includes('%')) {
    throw new Error('TSA URL host must not include an IPv6 zone identifier.');
  }
  if (isIP(rawHost) !== 0) {
    if (isDisallowedTsaIp(rawHost)) {
      throw new Error('TSA URL resolves to a private, loopback, or reserved IP address.');
    }
    return parsedUrl;
  }
  const records = await dnsLookup(rawHost, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Could not resolve TSA hostname.');
  }
  for (const rec of records) {
    if (!rec?.address || isDisallowedTsaIp(rec.address)) {
      throw new Error('TSA hostname resolves to a private, loopback, or reserved IP address.');
    }
  }
  return parsedUrl;
}

async function readCappedResponseBuffer(response: Response, maxBytes: number): Promise<Buffer> {
  const declaredLen = response.headers.get('content-length');
  if (declaredLen !== null) {
    const parsedLen = Number.parseInt(declaredLen, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new Error(`TSA response exceeds ${maxBytes} bytes limit.`);
    }
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`TSA response exceeds ${maxBytes} bytes limit.`);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`TSA response exceeds ${maxBytes} bytes limit.`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

interface DerTlvSlice {
  tag: number;
  headerLen: number;
  contentLen: number;
  valueStart: number;
  valueEnd: number;
}

function readDerTlv(buf: Buffer, offset: number): DerTlvSlice | null {
  if (offset < 0 || offset + 2 > buf.length) return null;
  const tag = buf[offset];
  const firstLen = buf[offset + 1];
  let headerLen = 2;
  let contentLen = 0;
  if ((firstLen & 0x80) === 0) {
    contentLen = firstLen;
  } else {
    const nb = firstLen & 0x7f;
    if (nb < 1 || nb > 3) return null;
    if (offset + 2 + nb > buf.length) return null;
    for (let i = 0; i < nb; i++) {
      contentLen = contentLen * 256 + buf[offset + 2 + i];
    }
    headerLen = 2 + nb;
  }
  const valueStart = offset + headerLen;
  const valueEnd = valueStart + contentLen;
  if (valueEnd > buf.length) return null;
  return { tag, headerLen, contentLen, valueStart, valueEnd };
}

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
    if (
      !req ||
      typeof req !== 'object' ||
      typeof req.tsaURL !== 'string' ||
      !req.tsaURL.trim() ||
      typeof req.signatureBase64 !== 'string' ||
      req.signatureBase64.length === 0 ||
      req.signatureBase64.length > MAX_SIGN_BASE64_CHARS ||
      !STRICT_BASE64_RE.test(req.signatureBase64)
    ) {
      return { ok: false, error: 'Invalid RFC 3161 timestamp request.' };
    }

    const parsedUrl = await assertPublicHttpsTsaUrl(req.tsaURL.trim());
    const sigBytes = Buffer.from(req.signatureBase64, 'base64');
    if (sigBytes.byteLength === 0) {
      return { ok: false, error: 'Invalid signature payload for timestamping.' };
    }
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
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      return { ok: false, error: `Timestamp server returned HTTP ${response.status}.` };
    }

    const respBuf = await readCappedResponseBuffer(response, MAX_TSA_RESPONSE_BYTES);
    // Unwrap outer TimeStampResp SEQUENCE { status PKIStatusInfo, timeStampToken ContentInfo }
    const outer = readDerTlv(respBuf, 0);
    if (!outer || outer.tag !== 0x30 || respBuf.length < 16) {
      return { ok: false, error: 'Invalid RFC 3161 response from TSA.' };
    }

    const statusInfo = readDerTlv(respBuf, outer.valueStart);
    if (!statusInfo || statusInfo.tag !== 0x30 || statusInfo.valueEnd > outer.valueEnd) {
      return { ok: false, error: 'Missing PKIStatusInfo in TSA response.' };
    }

    const statusInt = readDerTlv(respBuf, statusInfo.valueStart);
    if (
      !statusInt ||
      statusInt.tag !== 0x02 ||
      statusInt.contentLen < 1 ||
      statusInt.contentLen > 2 ||
      statusInt.valueEnd > statusInfo.valueEnd ||
      (respBuf[statusInt.valueStart] & 0x80) !== 0
    ) {
      return { ok: false, error: 'Malformed PKIStatus integer in TSA response.' };
    }

    let pkiStatus = 0;
    for (let i = 0; i < statusInt.contentLen; i++) {
      pkiStatus = pkiStatus * 256 + respBuf[statusInt.valueStart + i];
    }
    if (pkiStatus !== 0 && pkiStatus !== 1) {
      return { ok: false, error: `TSA server rejected timestamp request (PKIStatus=${pkiStatus}).` };
    }

    const tokenStart = statusInfo.valueEnd;
    const tokenTlv = readDerTlv(respBuf, tokenStart);
    if (!tokenTlv || tokenTlv.tag !== 0x30 || tokenTlv.valueEnd > outer.valueEnd) {
      return { ok: false, error: 'TSA server did not return a valid TimeStampToken.' };
    }

    const tokenDER = respBuf.subarray(tokenStart, tokenTlv.valueEnd);
    return { ok: true, tsaTokenBase64: tokenDER.toString('base64') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

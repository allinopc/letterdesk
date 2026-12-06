import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Generate a short-lived identity for isolated loopback protocol tests only.
// No shared private key is stored in source or trusted by production.
export function createEphemeralTlsFixture() {
  const directory = mkdtempSync(join(tmpdir(), "letterdesk-smtp-tls-"));
  const privateKeyPath = join(directory, "key.pem"), certificatePath = join(directory, "cert.pem");
  try {
    execFileSync("openssl", ["req", "-new", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", privateKeyPath, "-out", certificatePath, "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-days", "1"], { stdio: "pipe", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    return { key: readFileSync(privateKeyPath), cert: readFileSync(certificatePath) };
  } catch {
    throw new Error("Generating the isolated SMTP TLS fixture requires OpenSSL on PATH.");
  } finally {
    for (const file of [privateKeyPath, certificatePath]) {
      try { unlinkSync(file); } catch (error) { if (!["ENOENT", "EBUSY", "EPERM"].includes(error.code)) throw error; }
    }
    try { rmdirSync(directory); } catch (error) { if (!["ENOENT", "EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error; }
  }
}

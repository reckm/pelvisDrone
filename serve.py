#!/usr/bin/env python3
"""HTTPS-Server fürs lokale Netzwerk (Mikrofon und Service Worker brauchen HTTPS).

Beim ersten Start wird eine eigene kleine Zertifizierungsstelle (CA) in .cert/ erzeugt
und damit ein Serverzertifikat für die aktuelle IP signiert. Die CA einmal aufs iPhone
laden und vertrauen (Anleitung im README), dann ist die Verbindung ohne Warnung.

Aufruf:  python3 serve.py [port]     (Standard 8443)
"""
import http.server, os, socket, ssl, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CERT = ROOT / ".cert"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8443


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def run(*args):
    subprocess.run(args, check=True, cwd=CERT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def ensure_certs(ip, host):
    CERT.mkdir(exist_ok=True)
    if not (CERT / "ca.crt").exists():
        run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "3650",
            "-keyout", "ca.key", "-out", "ca.crt", "-subj", "/CN=Drone Local CA",
            "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    stamp = CERT / "server.for"
    want = f"{ip} {host}"
    if stamp.exists() and stamp.read_text() == want and (CERT / "server.crt").exists():
        return
    (CERT / "server.ext").write_text(
        "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\n"
        f"subjectAltName=IP:{ip},IP:127.0.0.1,DNS:localhost,DNS:{host}\n")
    run("openssl", "req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key",
        "-out", "server.csr", "-subj", f"/CN={ip}")
    # iOS akzeptiert Serverzertifikate höchstens 825 Tage
    run("openssl", "x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key",
        "-CAcreateserial", "-days", "800", "-sha256", "-extfile", "server.ext", "-out", "server.crt")
    stamp.write_text(want)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/ca.crt":
            data = (CERT / "ca.crt").read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/x-x509-ca-cert")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path.startswith("/.") or path.startswith("/tools") or path.endswith(".py"):
            self.send_error(404)
            return
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".webmanifest": "application/manifest+json", ".js": "text/javascript",
                      ".mjs": "text/javascript", ".wav": "audio/wav"}


if __name__ == "__main__":
    ip = lan_ip()
    host = socket.gethostname().split(".")[0] + ".local"
    ensure_certs(ip, host)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(CERT / "server.crt", CERT / "server.key")
    srv = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print(f"\n  Drone läuft:   https://{ip}:{PORT}/")
    print(f"  oder:          https://{host}:{PORT}/")
    print(f"  CA fürs iPhone: https://{ip}:{PORT}/ca.crt   (einmalig, siehe README)\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass

"""Generate a disposable CA and a TLS certificate valid for 127.0.0.1."""
import argparse
import subprocess
from pathlib import Path


def generate_tls(directory, openssl):
    # A fresh directory keeps repeated runs from replacing an active CA or key.
    directory.mkdir(mode=0o700)

    def run(*args):
        subprocess.run([openssl, *args], cwd=directory, check=True, capture_output=True)

    run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "7",
        "-keyout", "ca.key", "-out", "ca.pem", "-subj", "/CN=AETHERA-94 Local Test CA",
        "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
        "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    run("req", "-new", "-newkey", "rsa:2048", "-nodes", "-sha256",
        "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=127.0.0.1")
    (directory / "server.ext").write_text(
        "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
        "extendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n",
        encoding="ascii",
    )
    run("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
        "-out", "server.crt", "-days", "7", "-sha256", "-extfile", "server.ext")
    run("verify", "-CAfile", "ca.pem", "-verify_ip", "127.0.0.1", "server.crt")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="new directory outside the source checkout")
    parser.add_argument("--openssl", default="openssl", help="OpenSSL executable")
    args = parser.parse_args()
    try:
        generate_tls(args.directory, args.openssl)
    except subprocess.CalledProcessError as error:
        parser.exit(1, error.stderr.decode(errors="replace"))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Encrypt / decrypt the synced data files (shared format with lib/crypt.js).

Layout of a <name>.json.enc file:
    b"CCE1" + 12-byte random nonce + AES-256-GCM(gzip(original bytes)) + 16-byte tag
Key: env DATA_KEY, 64 hex characters. Never printed. While DATA_KEY_NEXT is also set (a key
change, docs/SETUP-AUTH.md), files are written with DATA_KEY_NEXT and read with either key, so
the next publish moves every file to the new key.

Usage:
    data_crypt.py encrypt <src.json> <dst.json.enc>   # leaves dst alone if it already holds src
    data_crypt.py decrypt <src.json.enc> <dst.json>
    data_crypt.py check-key            # exit 0 if DATA_KEY is usable
"""
import gzip
import os
import re
import sys

MAGIC = b"CCE1"


def _hex(name):
    k = os.environ.get(name, "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", k):
        sys.exit(f"{name} missing or not 64 hex characters")
    return bytes.fromhex(k)


def key():
    """The key new files are written with."""
    return _hex("DATA_KEY_NEXT") if os.environ.get("DATA_KEY_NEXT") else _hex("DATA_KEY")


def keys():
    """Every key a file may be encrypted with, the write key first."""
    out = [key()]
    if os.environ.get("DATA_KEY_NEXT"):
        old = _hex("DATA_KEY")
        if old not in out:
            out.append(old)
    return out


def encrypt_bytes(data, k):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    nonce = os.urandom(12)
    # mtime=0 so identical data gives identical gzip bytes (the nonce still makes each .enc unique)
    return MAGIC + nonce + AESGCM(k).encrypt(nonce, gzip.compress(data, compresslevel=9, mtime=0), None)


def decrypt_bytes(blob, k):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    if len(blob) < 32 or blob[:4] != MAGIC:
        raise ValueError("not a CCE1 file")
    return gzip.decompress(AESGCM(k).decrypt(blob[4:16], blob[16:], None))


def decrypt_any(blob, ks):
    err = None
    for k in ks:
        try:
            return decrypt_bytes(blob, k)
        except Exception as e:  # wrong key: try the next one
            err = e
    raise err or ValueError("no key")


def main(argv):
    if len(argv) == 2 and argv[1] == "check-key":
        for k in keys():
            decrypt_bytes(encrypt_bytes(b"{}", k), k)  # also proves the cryptography package is installed
        return 0
    if len(argv) != 4 or argv[1] not in ("encrypt", "decrypt"):
        sys.exit(__doc__)
    k = key()
    with open(argv[2], "rb") as f:
        src = f.read()
    if argv[1] == "encrypt" and os.path.exists(argv[3]):
        # Unchanged data keeps its existing .enc (random nonces would otherwise make every
        # publish a "change" and push a new commit every cycle).
        try:
            with open(argv[3], "rb") as f:
                if decrypt_bytes(f.read(), k) == src:
                    return 0
        except Exception:
            pass  # unreadable / old key: re-encrypt
    out = encrypt_bytes(src, k) if argv[1] == "encrypt" else decrypt_any(src, keys())
    tmp = argv[3] + ".tmp"
    with open(tmp, "wb") as f:
        f.write(out)
    os.replace(tmp, argv[3])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

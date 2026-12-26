"""Verify public production routing from outside the Compose network."""
import argparse
import contextlib
import http.client
import json
import socket
import ssl
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit


def connection(origin, address=None, ca=None):
    class HTTPS(http.client.HTTPSConnection):
        def connect(self):
            sock = socket.create_connection((address or origin.hostname, self.port), self.timeout)
            self.sock = self._context.wrap_socket(sock, server_hostname=origin.hostname)

    return HTTPS(origin.hostname, origin.port, timeout=10, context=ssl.create_default_context(cafile=ca))


def check_routes(origin, address, ca):
    routes = {
        "/_matrix/client/versions": 200,
        "/_matrix/federation/v1/version": 404,
        "/_matrix/key/v2/server": 404,
        "/.well-known/matrix/server": 404,
        "/_synapse/admin/v1/server_version": 404,
        "/_synapse/admin/v1/register": 404,
        "/_matrix/client/v3/register": 404,
        "/_matrix/media/v3/download/example.invalid/media": 404,
        "/_synapse/metrics": 404,
    }
    with contextlib.closing(connection(origin, address, ca)) as client:
        for path, expected in routes.items():
            client.request("GET", path)
            response = client.getresponse()
            response.read()
            if response.status != expected:
                raise SystemExit(f"Route check failed for {path} (HTTP {response.status})")
            if response.getheader("Strict-Transport-Security", "").split(";")[0] != "max-age=31536000":
                raise SystemExit("Strict-Transport-Security header is missing")
        client.request("POST", "/_synapse/client/openlivemessenger/v1/social", b"{}",
                       {"Content-Type": "application/json"})
        response = client.getresponse()
        response.read()
        if response.status != 401:
            raise SystemExit("Social route did not require a device token")
        client.request("POST", "/_synapse/client/openlivemessenger/v1/social", b"x" * 2049,
                       {"Content-Type": "application/json"})
        if client.getresponse().status != 413:
            raise SystemExit("Social request exceeded the accepted body size")
    print("TLS, client routes and private endpoint checks passed")


def workload(origin, address, ca, count, workers):
    def check(_):
        start = time.monotonic()
        with contextlib.closing(connection(origin, address, ca)) as client:
            client.request("GET", "/_matrix/client/versions")
            response = client.getresponse()
            response.read()
            if response.status != 200:
                raise RuntimeError("Client versions request failed")
        return (time.monotonic() - start) * 1000

    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=workers) as executor:
        timings = sorted(executor.map(check, range(count)))
    summary = {
        "requests": count,
        "concurrency": workers,
        "requests_per_second": round(count / (time.monotonic() - started), 1),
        "p50_ms": round(timings[(count - 1) * 50 // 100], 1),
        "p95_ms": round(timings[(count - 1) * 95 // 100], 1),
    }
    print(json.dumps(summary))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", type=urlsplit)
    parser.add_argument("--address", help="Use this IP for staging while retaining TLS hostname validation")
    parser.add_argument("--ca", help="Additional trusted certificate file for a private staging deployment")
    parser.add_argument("--requests", type=int, default=0, choices=range(0, 1001), metavar="0..1000")
    parser.add_argument("--concurrency", type=int, default=5, choices=range(1, 21), metavar="1..20")
    args = parser.parse_args()
    if args.origin.scheme != "https" or not args.origin.hostname or args.origin.username or args.origin.password:
        parser.error("Pass an HTTPS origin without credentials")
    check_routes(args.origin, args.address, args.ca)
    if args.requests:
        workload(args.origin, args.address, args.ca, args.requests, args.concurrency)


if __name__ == "__main__":
    main()

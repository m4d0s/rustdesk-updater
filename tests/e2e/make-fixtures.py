"""Builds fake rustdesk-server releases for the e2e tests.

usage: make-fixtures.py OUTDIR LATEST VERSION...
Every VERSION gets OUTDIR/<version>-rustdesk-server-linux-amd64.zip with
fake hbbs/hbbr; OUTDIR/release.json describes LATEST like the GitHub API.
"""
import hashlib, json, os, sys, zipfile

out, latest, versions = sys.argv[1], sys.argv[2], sys.argv[3:]
here = os.path.dirname(os.path.abspath(__file__))
template = open(os.path.join(here, "fake-server.sh")).read()
os.makedirs(out, exist_ok=True)
asset = "rustdesk-server-linux-amd64.zip"
digests = {}
for v in versions:
    path = os.path.join(out, f"{v}-{asset}")
    with zipfile.ZipFile(path, "w") as z:
        for name in ("hbbs", "hbbr", "rustdesk-utils"):
            info = zipfile.ZipInfo(f"amd64/{name}")
            info.external_attr = 0o755 << 16
            z.writestr(info, template.replace("@VERSION@", v))
    digests[v] = hashlib.sha256(open(path, "rb").read()).hexdigest()
    # Also a plain copy of the binaries for "already installed" setups.
    for name in ("hbbs", "hbbr"):
        p = os.path.join(out, f"{v}-{name}")
        open(p, "w").write(template.replace("@VERSION@", v))
        os.chmod(p, 0o755)
release = {
    "tag_name": latest,
    "assets": [{
        "name": asset,
        "digest": "sha256:" + digests[latest],
        "browser_download_url": f"https://github.com/rustdesk/rustdesk-server/releases/download/{latest}/{asset}",
    }],
}
json.dump(release, open(os.path.join(out, "release.json"), "w"), indent=1)

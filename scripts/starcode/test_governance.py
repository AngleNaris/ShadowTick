import subprocess


def test_project_delivery_contract():
    subprocess.run(["node", "scripts/starcode/verify.mjs"], check=True)

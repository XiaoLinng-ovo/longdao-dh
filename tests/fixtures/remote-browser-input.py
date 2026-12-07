"""Run the production browser bridge against a local, ordinary range input."""
import asyncio
import argparse
import importlib.util
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

spec = importlib.util.spec_from_file_location(
    "login_driver", Path(__file__).parents[2] / "scripts/buyin-browser-login.py"
)
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)
parser = argparse.ArgumentParser()
parser.add_argument('--profile', required=True)
parser.add_argument('--site')
args = parser.parse_args()
origin, profile = os.environ['LOCAL_INPUT_ORIGIN'], args.profile
assert urlparse(origin).hostname == "127.0.0.1"
driver.LOGIN_URL = origin + "/range"
driver.DOUYIN_LOGIN_URL = origin + "/range"
driver.LOGIN_HOSTS = {"127.0.0.1"}
delay = float(os.environ.get('LOCAL_INPUT_PROBE_DELAY', '0'))
if delay:
    original_probe = driver.douyin_authenticated

    async def delayed_probe(*args, **kwargs):
        global delay
        seconds, delay = delay, 0
        if seconds:
            await asyncio.sleep(seconds)
        return await original_probe(*args, **kwargs)

    driver.douyin_authenticated = delayed_probe
sys.argv = [sys.argv[0], "--profile", profile, '--site', 'douyin']
asyncio.run(driver.main())

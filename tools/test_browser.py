# Runs tools/bridge-test.html in headless Chromium and prints the report. Serve the repo first:
#   python3 -m http.server 8812 &   then   python3 tools/test_browser.py
import asyncio, json, sys
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        pg = await b.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto('http://localhost:8812/tools/bridge-test.html')
        await pg.wait_for_function('window.done === true', timeout=240000)
        res = await pg.evaluate('window.results')
        for k, v in res.items(): print(('FAIL ' if isinstance(v, str) and v.startswith('FAIL') else 'ok   ') + k + ': ' + json.dumps(v))
        if errs: print('page errors:', errs)
        await b.close()
        sys.exit(1 if any(isinstance(v, str) and v.startswith('FAIL') for v in res.values()) else 0)
asyncio.run(main())

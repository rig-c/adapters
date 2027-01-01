import { expect } from '@playwright/test';

// Keep the init script self-contained. Playwright serializes it into the page.
export async function installTimingTrace(page, target) {
  await page.addInitScript((target) => {
    const prepared = target === 'prepared';
    const callers = {
      prepared: /\b(runPreparedFrames|collectPreparedRuns)\b/,
      shared: /\brunSameFramePair\b/,
      isolated: /\brunIsolatedCompletionPair\b/,
    };
    window.__timingEvents = [];
    window.__captureTiming = !prepared;
    const now = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', { configurable: true, value() {
      const caller = new Error().stack?.split('\n')[2] ?? '';
      if (window.__captureTiming && callers[target].test(caller)) window.__timingEvents.push('now');
      return now();
    } });
    const methods = prepared
      ? ['finish', 'drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']
      : ['finish'];
    for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      for (const name of methods) {
        if (typeof proto[name] !== 'function') continue;
        const original = proto[name];
        proto[name] = function (...args) {
          const result = original.apply(this, args);
          if (window.__captureTiming) window.__timingEvents.push(name === 'finish' ? 'finish' : 'draw');
          return result;
        };
      }
    }
    if (target === 'shared') {
      // Exclude asynchronous query polling from the whole-frame clock trace.
      const proto = WebGL2RenderingContext.prototype;
      const get = proto.getExtension;
      proto.getExtension = function (name) {
        return name === 'EXT_disjoint_timer_query_webgl2' ? null : get.call(this, name);
      };
    }
  }, target);
}

export async function trace(page, arm, protocol, repro, mutant = 'none') {
  if (mutant !== 'none') {
    await page.route('**/bench/main.ts', async (route) => {
      const response = await route.fetch();
      let body = await response.text();
      const boundary = /if \(timingProtocol === ["']gpu-complete-v2["']\) gl\.finish\(\);/g;
      // Both repro passes share runPreparedFrames and its one completion boundary.
      expect(body.match(boundary)?.length).toBe(1);
      body = body.replace(boundary, '/* completion boundary removed */');
      if (mutant === 'batch-only') {
        const summary = 'return summarizeFrameBatch(prepared, times,';
        expect(body.split(summary)).toHaveLength(2);
        body = body.replace(summary, `gl.finish(); ${summary}`);
      }
      await route.fulfill({ response, body });
    });
  }
  await installTimingTrace(page, 'prepared');
  await page.goto('/bench/index.html');
  await page.waitForFunction(() => Boolean(window.__rigBench));
  return page.evaluate(async ({ arm, protocol, repro }) => {
    const bench = window.__rigBench;
    await bench.prepareBenchmarkStage('spineboy', arm, 1, 2);
    window.__captureTiming = true;
    try {
      const rows = await bench.collectPreparedRuns(1, 3, repro, protocol);
      return { events: window.__timingEvents, rows };
    } finally {
      window.__captureTiming = false;
      await bench.disposePreparedStage();
    }
  }, { arm, protocol, repro });
}

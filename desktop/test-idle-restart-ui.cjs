const { app, dialog } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');

const task = 'Finish the run before restarting';
const reply = 'Saved before the native restart.';

async function waitFor(check, message) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await delay(50);
  }
  assert.fail(message);
}

module.exports = async (win) => {
  const js = script => win.webContents.executeJavaScript(script);
  const state = () => js('window.barecode.state()');
  let server;
  try {
    // The production receipt is written on ready-to-show, not did-finish-load.
    const ready = new Promise(resolve => win.once('ready-to-show', resolve));
    await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    if (process.env.BARECODE_E2E_IDLE_RESTART === 'reopen') {
      await ready;
      const restored = await state();
      assert.equal(restored.activeId, null);
      assert.equal(restored.workspace.path, process.env.BARECODE_E2E_RESTART_WORKSPACE);
      assert.equal(restored.runs.length, 1);
      assert.equal(restored.runs[0].status, 'done');
      await waitFor(() => js("document.querySelectorAll('.run-link').length === 1"), 'Conversation not restored in sidebar');
      await js("document.querySelector('.run-link').click()");
      await waitFor(() => js(`document.getElementById('feed').textContent.includes(${JSON.stringify(reply)})`),
        'Saved reply not restored in transcript');
      console.log('Sending native restart request to the idle app');
      process.kill(process.pid, 'SIGUSR2');
      // The parent expects a normal exit; do not quit from the test driver.
      return;
    }

    // Hold the provider response until the real signal handler has blocked new runs.
    let respond;
    server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        respond = () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply }, finish_reason: 'stop' }] }));
        };
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.BARECODE_E2E_RESTART_WORKSPACE] });
    await js('window.barecode.choose()');
    const config = { task, provider: 'compatible', model: 'fixture', key: 'fixture',
      apiBase: `http://127.0.0.1:${server.address().port}/v1` };
    const run = options => js(`window.barecode.run(${JSON.stringify(options)})`);
    const started = await run(config);
    assert.equal(started.ok, true, JSON.stringify(started));
    await waitFor(() => respond, 'Worker did not reach the held provider response');
    process.kill(process.pid, 'SIGUSR2');
    await waitFor(async () => (await run({ ...config, task: 'Must not start' })).error ===
      'Barecode is preparing to restart for an upgrade.', 'Native restart did not block new runs');
    assert.equal((await state()).activeId, started.id);
    console.log('Native restart deferred while run was active');
    respond();
    server.close();
    // Do not call app.quit/exit here. The production idle path must exit on its own.
  } catch (error) {
    console.error(error);
    server?.close();
    app.exit(1);
  }
};

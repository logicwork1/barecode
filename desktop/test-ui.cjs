const { app, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createServer } = require('node:http');

module.exports = async (win) => {
  if (process.env.BARECODE_E2E_IDLE_RESTART) return require('./test-idle-restart-ui.cjs')(win);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barecode-ui-test-'));
  let server;
  let code = 1;
  const js = (script) => win.webContents.executeJavaScript(script, true);
  const expect = async (script, message) => {
    for (let i = 0; i < 100; i++) {
      if (await js(`Boolean(${script})`)) return;
      await new Promise(r => setTimeout(r, 60));
    }
    throw new Error(`${message}: ${await js('document.body.innerText')}`);
  };
  try {
    await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    if (process.env.BARECODE_E2E_HANDOFF) {
      const spec = JSON.parse(process.env.BARECODE_E2E_HANDOFF);
      const mode = process.env.BARECODE_E2E_HANDOFF_MODE;
      const started = `Started by Barecode v${spec.toVersion}`;
      if (mode === 'reimport') {
        await expect(`document.getElementById('handoff-status').textContent.includes(${JSON.stringify(started)}) &&
          document.getElementById('feed').textContent.includes('Handoff completed.')`, 'Completed handoff was not restored');
        assert.equal((await js('window.barecode.state()')).activeId, null);
        code = 0;
        return;
      }
      await expect(`document.getElementById('task').value === ${JSON.stringify(spec.task)} &&
        document.getElementById('handoff-status').textContent.includes('v${spec.fromVersion} → v${spec.toVersion}')`, 'Handoff not shown');
      assert.equal(await js(`document.getElementById('stop').hidden`), true);
      if (mode === 'send') {
        let requests = 0;
        server = createServer((req, res) => {
          res.setHeader('Content-Type', 'application/json');
          if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'handoff-fixture' }] }));
          req.resume();
          req.once('end', () => {
            requests++;
            res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Handoff completed.' }, finish_reason: 'stop' }] }));
          });
        });
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        await js(`document.getElementById('settings').click();
          document.querySelector('input[value=compatible]').click();
          document.getElementById('endpoint').value = 'http://127.0.0.1:${server.address().port}/v1';
          document.getElementById('settings-form').requestSubmit();
          document.getElementById('settings-close').click();
          document.getElementById('model-label').click();`);
        await expect(`document.querySelector('.model-option')?.textContent.includes('handoff-fixture')`, 'Fixture model missing');
        await js(`document.querySelector('.model-option').click()`);
        assert.equal(requests, 0);
        assert.equal((await js('window.barecode.state()')).runs[0].status, 'draft');
        await js(`document.getElementById('start').click()`);
        await expect(`document.getElementById('handoff-status').textContent.includes(${JSON.stringify(started)}) &&
          document.getElementById('feed').textContent.includes('Handoff completed.') && document.getElementById('stop').hidden`,
          'Sending the draft did not complete with a version receipt');
        assert.equal(requests, 1);
        code = 0;
        return;
      }
      await js(`document.getElementById('composer').requestSubmit()`);
      await expect(`document.getElementById('settings-dialog').open && !document.querySelector('[data-page=accounts]').hidden`, 'Signed-out handoff should ask for login');
      assert.equal(await js(`document.getElementById('task').value`), spec.task);
      code = 0;
      return;
    }
    await expect(`document.querySelector('.empty-project h2')?.textContent === 'Open a workspace' && !document.getElementById('open-folder').disabled`, 'Clean start was not rendered');
    assert.equal(await js(`document.querySelectorAll('.run-link').length`), 0);
    assert.equal(await js(`document.getElementById('composer-area').hidden`), true);
    assert.equal(await js('typeof require'), 'undefined');
    const version = require('./package.json').version;
    assert.equal(await js(`document.getElementById('app-version').textContent`), `Barecode v${version}`);
    await js(`document.getElementById('settings').click()`);
    await expect(`document.getElementById('settings-title').textContent === 'Providers & models' && document.querySelectorAll('.provider-option').length === 3`, 'Provider settings not shown');
    if (process.env.BARECODE_SETTINGS_PREVIEW) {
      fs.writeFileSync(process.env.BARECODE_SETTINGS_PREVIEW, (await win.webContents.capturePage()).toPNG());
    }
    for (const [category, title] of [['general', 'General'], ['accounts', 'Accounts'], ['workspace', 'Workspace & shell']]) {
      await js(`document.querySelector('[data-settings="${category}"]').click()`);
      assert.equal(await js(`document.getElementById('settings-title').textContent`), title);
      assert.ok(await js(`!document.querySelector('[data-page="${category}"]').hidden`));
    }
    const profile = app.getPath('userData');
    assert.equal(require('./upgrade-result.cjs').saveUpgradeResult(profile, '0.6.5', '0.6.6', 'rollback'), true);
    await js(`document.getElementById('settings-close').click(); document.getElementById('settings').click();`);
    await js(`document.querySelector('[data-settings="general"]').click(); document.getElementById('theme-dark').click()`);
    await expect(`document.getElementById('upgrade-result').textContent.includes('Restored v0.6.5 after v0.6.6 failed to start')`,
      'Rollback summary not shown in General settings');
    assert.equal(await js(`getComputedStyle(document.documentElement).colorScheme`), 'dark');
    assert.equal(await js(`window.barecode.appearance()`), 'dark');
    await win.webContents.reload();
    await expect(`document.documentElement.dataset.theme === 'dark' && document.querySelector('.empty-project h2')`, 'Dark theme was not restored');
    await js(`document.getElementById('settings').click(); document.querySelector('[data-settings="general"]').click(); document.getElementById('theme-light').click()`);
    assert.equal(await js(`getComputedStyle(document.documentElement).colorScheme`), 'light');
    assert.equal(await js(`document.getElementById('theme-light').getAttribute('aria-pressed')`), 'true');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'appearance.json'), 'utf8')), { theme: 'light' });
    await js(`document.getElementById('settings-close').click()`);
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'old\n');
    fs.writeFileSync(path.join(dir, 'prior.txt'), 'original\n');
    git('add', 'hello.txt', 'prior.txt');
    git('-c', 'user.email=test@example.org', '-c', 'user.name=Test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'user baseline\n');
    fs.writeFileSync(path.join(dir, 'prior.txt'), 'user change before run\n');
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    const requests = [], discovery = [];
    let finishStream;
    const useTool = (id, command) => [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command }) } }];
    server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        discovery.push(req.headers.authorization);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'another-model' }, { id: 'fixture-mock' }] }));
        return;
      }
      let bytes = '';
      req.on('data', b => { bytes += b; });
      req.on('end', () => {
        const payload = JSON.parse(bytes);
        requests.push({ path: req.url, auth: req.headers.authorization, payload });
        const n = requests.length;
        if (n === 3) {
          const frame = event => res.write('data: ' + JSON.stringify(event) + '\n\n');
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          frame({id:'fixture-stream', choices:[{ index:0, delta:{ content:'The file now ' }, finish_reason:null }]});
          finishStream = () => {
            frame({choices:[{index:0,delta:{content:'contains updated.\n\n```txt\nupdated\n```\n<img src=x>'},finish_reason:null}]});
            frame({choices:[{index:0,delta:{},finish_reason:'stop'}]});
            frame({choices:[], usage:{prompt_tokens:100, completion_tokens:10, prompt_tokens_details:{cached_tokens:20}}});
            res.end('data: [DONE]\n\n');
          };
          return;
        }
        const calls = n === 1 ? [...useTool('deny', 'touch marker.txt'),
          ...useTool('allow', "printf 'updated\\n' > hello.txt; cat hello.txt")] :
          n === 4 ? useTool('cancel', 'touch canceled.txt') :
          n === 5 ? useTool('auto', 'touch auto-approved.txt') : null;
        const message = calls ? { role: 'assistant', content: null, tool_calls: calls } :
          { role: 'assistant', content: n === 6 ? 'Created auto-approved.txt.' : n === 3 ? 'The file now contains updated.' : 'Updated hello.txt.' };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message, finish_reason: calls ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 20 } } }));
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await js(`document.getElementById('open-folder').click()`);
    await expect(`document.querySelectorAll('.workspace-link.active').length === 1 && !document.getElementById('composer-area').hidden`, 'Did not open workspace');
    assert.equal(await js(`document.getElementById('inspector').hidden`), true);
    await js(`document.getElementById('review-toggle').click()`);
    assert.equal(await js(`document.getElementById('inspector').hidden`), false);
    await js(`document.getElementById('review-close').click()`);
    await js(`document.getElementById('task').value = 'Sign-in needed'; document.getElementById('composer').requestSubmit()`);
    await expect(`document.getElementById('settings-dialog').open && !document.querySelector('[data-page=accounts]').hidden`, 'Signed-out GPT should prompt for login');
    assert.equal(requests.length, 0);
    assert.equal(await js(`document.getElementById('task').value`), 'Sign-in needed');
    await js(`document.querySelector('[data-settings=providers]').click();
      document.querySelector('input[value=compatible]').click();
      document.getElementById('endpoint').value = 'http://127.0.0.1:${server.address().port}/v1';
      document.getElementById('api-key').value = 'only-a-test-value';
      document.getElementById('settings-form').requestSubmit();
      document.getElementById('settings-close').click();
      document.getElementById('model-label').click();`);
    await expect(`document.querySelectorAll('.model-option').length === 2`, 'Model list was not discovered');
    assert.equal(await js(`document.querySelector('input#model') === null`), true);
    assert.deepEqual(discovery, ['Bearer only-a-test-value']);
    await js(`document.getElementById('models-search').value = 'fixture'; document.getElementById('models-search').dispatchEvent(new Event('input'));`);
    assert.equal(await js(`document.querySelectorAll('.model-option').length`), 1);
    if (process.env.BARECODE_MODELS_PREVIEW) fs.writeFileSync(process.env.BARECODE_MODELS_PREVIEW, (await win.webContents.capturePage()).toPNG());
    await js(`document.querySelector('.model-option').click();
      const t = document.getElementById('task'); t.value = 'Update hello.txt'; t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
      t.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      t.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', isComposing:true, bubbles:true, cancelable:true}));
      t.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true, cancelable:true}));
      t.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));`);
    assert.equal(requests.length, 0);
    win.focus();
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter', modifiers: ['shift'] });
    win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers: ['shift'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter', modifiers: ['shift'] });
    await expect(`document.getElementById('task').value.endsWith('\\n')`, 'Shift+Enter did not insert a newline');
    assert.equal(requests.length, 0);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await expect(`document.querySelector('#approval-panel pre')?.textContent.includes('touch marker')`, 'Expected first command approval');
    assert.equal(fs.existsSync(path.join(dir, 'marker.txt')), false);
    await js(`document.getElementById('deny-command').click()`);
    await expect(`document.querySelector('#approval-panel pre')?.textContent.includes('printf')`, 'Expected second command approval');
    assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'user baseline\n');
    await js(`document.getElementById('allow-command').click()`);
    await expect(`document.getElementById('run-status').textContent.includes('COMPLETED') && document.getElementById('diff-view').textContent.includes('+updated')`, 'Final or Git diff missing');
    assert.deepEqual(await js(`Array.from(document.querySelectorAll('#changed-files .file-row')).map(e => e.title)`), ['hello.txt']);
    assert.match(await js(`document.getElementById('diff-view').textContent`), /-user baseline/);
    await js(`document.getElementById('review-scope-workspace').click()`);
    await expect(`document.getElementById('changed-files').textContent.includes('prior.txt')`, 'Working tree did not include the pre-existing change');
    await js(`document.getElementById('review-scope-run').click()`);
    assert.equal(fs.readFileSync(path.join(dir, 'prior.txt'), 'utf8'), 'user change before run\n');
    assert.equal(fs.existsSync(path.join(dir, 'marker.txt')), false);
    assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'updated\n');
    if (process.env.BARECODE_PREVIEW) fs.writeFileSync(process.env.BARECODE_PREVIEW, (await win.webContents.capturePage()).toPNG());
    assert.equal(requests[0].path, '/v1/chat/completions');
    assert.equal(requests[0].auth, 'Bearer only-a-test-value');
    assert.equal(requests[0].payload.model, 'fixture-mock');
    const settings = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'model-settings.json'), 'utf8'));
    assert.equal(settings.provider, 'compatible');
    assert.equal(settings.model, 'fixture-mock');
    assert.equal(settings.key, undefined);
    const publicPrefs = await js(`window.barecode.preferences()`);
    assert.equal(publicPrefs.connections.compatible.keySaved, true);
    assert.equal(JSON.stringify(publicPrefs).includes('only-a-test-value'), false);
    const results = requests[1].payload.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    assert.deepEqual(results.map(r => r.status), ['denied by operator', 'exited']);
    assert.equal(results[1].output, 'updated\n');
    const database = path.join(app.getPath('userData'), 'workbench.json');
    const sessionId = JSON.parse(fs.readFileSync(database, 'utf8')).runs[0].id;
    await win.webContents.reload();
    await expect(`document.querySelectorAll('.run-link').length === 1 && document.getElementById('model-label').textContent.includes('fixture-mock')`, 'Conversation reload failed');
    await expect(`document.getElementById('model-label').textContent.includes('fixture-mock')`, 'Saved model not restored');
    assert.equal(discovery.at(-1), 'Bearer only-a-test-value');
    await js(`document.querySelector('.run-link').click();
      document.getElementById('task').value = 'What does that file contain now?';
      document.getElementById('composer').requestSubmit();`);
    await expect(`document.querySelector('#live-reply .reply-live') && document.getElementById('live-reply').textContent.includes('The file now') && document.getElementById('run-status').textContent.includes('Writing reply')`, 'Streaming text not visible before completion');
    assert.ok(finishStream);
    finishStream();
    await expect(`document.getElementById('feed').textContent.includes('The file now contains updated.') && document.getElementById('stop').hidden`, 'Follow-up did not complete');
    assert.equal(await js(`document.querySelector('#feed .reply-code code').textContent`), 'updated');
    assert.equal(await js(`document.querySelector('#feed img')`), null);
    const continued = JSON.parse(fs.readFileSync(database, 'utf8'));
    assert.equal(continued.runs.length, 1);
    assert.equal(continued.runs[0].id, sessionId);
    assert.equal(continued.runs[0].events.filter(e => e.type === 'user').length, 1);
    assert.ok(requests[2].payload.messages.some(m => m.role === 'assistant' && m.content === 'Updated hello.txt.'));
    assert.ok(requests[2].payload.messages.some(m => m.role === 'tool' && JSON.parse(m.content).output === 'updated\n'));
    assert.equal(requests[2].payload.messages.at(-1).content, 'What does that file contain now?');
    assert.ok(await js(`document.getElementById('feed').textContent.includes('Update hello.txt')`));
    await js(`document.getElementById('review-toggle').click(); document.getElementById('trace-tab').click();`);
    await expect(`document.querySelectorAll('#trace-picker option').length === 3 && document.getElementById('trace-view').textContent.includes('What does that file contain now?')`, 'Trace request messages were not shown');
    assert.match(await js(`document.getElementById('trace-view').textContent`), /Tools · 1/);
    if (process.env.BARECODE_TRACE_PREVIEW) fs.writeFileSync(process.env.BARECODE_TRACE_PREVIEW, (await win.webContents.capturePage()).toPNG());
    await js(`document.querySelector('[data-trace-pane=response]').click()`);
    await expect(`document.getElementById('trace-view').textContent.includes('The file now contains updated.')`, 'Trace response body was not shown');
    const records = await js(`window.barecode.traceList(${JSON.stringify(sessionId)})`);
    const latestTrace = await js(`window.barecode.traceRead(${JSON.stringify(sessionId)},${JSON.stringify(records[0].id)})`);
    assert.deepEqual(latestTrace.request.body, requests[2].payload);
    assert.equal(latestTrace.response.body.usage.prompt_tokens, 100);
    assert.equal(latestTrace.response.events.length, 4);
    assert.ok(!JSON.stringify(latestTrace).includes('only-a-test-value'));
    assert.equal(await js(`window.barecode.traceRead(${JSON.stringify(sessionId)},'../chatgpt.enc')`), null);
    await js(`document.getElementById('changes-tab').click(); document.getElementById('new-task').click();`);
    await expect(`document.querySelectorAll('.run-link').length === 2 && document.querySelector('.run-link.current').textContent.includes('New conversation') && !document.getElementById('new-task').disabled`, 'New conversation was not created');
    const draftId = JSON.parse(fs.readFileSync(database, 'utf8')).runs[0].id;
    await js(`document.getElementById('task').value = 'Test Stop'; document.getElementById('composer').requestSubmit()`);
    await expect(`document.querySelector('#approval-panel pre')?.textContent.includes('canceled.txt')`, 'Expected cancel command approval');
    await js(`document.getElementById('stop').click()`);
    await expect(`document.getElementById('run-status').textContent.includes('STOPPED') && document.getElementById('stop').hidden`, 'Stop did not cancel pending approval');
    assert.equal(fs.existsSync(path.join(dir, 'canceled.txt')), false);
    assert.equal(JSON.parse(fs.readFileSync(database, 'utf8')).runs[0].id, draftId);
    const mode = () => js(`document.getElementById('permission-mode').value`);
    const changeMode = value => js(`{
      const select = document.getElementById('permission-mode');
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event('change'));
    }`);
    let chosenResponse = 0, confirmationCount = 0;
    dialog.showMessageBox = async (_window, options) => {
      assert.match(options.detail, /not a sandbox/);
      assert.equal(options.defaultId, 0);
      confirmationCount++;
      return { response: chosenResponse };
    };
    assert.equal(await mode(), 'ask');
    await changeMode('full');
    await expect(`!document.getElementById('permission-mode').disabled`, 'Permission dialog did not return');
    assert.equal(await mode(), 'ask');
    chosenResponse = 1;
    await changeMode('full');
    await expect(`document.getElementById('permission-mode').value === 'full'`, 'Full access was not enabled');
    assert.equal(confirmationCount, 2);
    await js(`document.getElementById('new-task').click()`);
    await expect(`document.querySelectorAll('.run-link').length === 3 && !document.getElementById('new-task').disabled`, 'Full access conversation was not created');
    await js(`document.getElementById('task').value = 'Exercise full access'; document.getElementById('composer').requestSubmit()`);
    await expect(`document.getElementById('feed').textContent.includes('Created auto-approved.txt.') && document.getElementById('stop').hidden`, 'Full access run did not finish without approval');
    assert.equal(await js(`document.getElementById('approval-panel').hidden`), true);
    assert.equal(fs.existsSync(path.join(dir, 'auto-approved.txt')), true);
    assert.ok(requests[5].payload.messages.some(m => m.role === 'tool' && JSON.parse(m.content).exit_code === 0));
    const second = path.join(dir, 'second-workspace');
    fs.mkdirSync(second);
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [second] });
    await js(`document.getElementById('open-folder').click()`);
    await expect(`document.getElementById('workspace-name').textContent === 'second-workspace'`, 'Did not switch workspaces');
    assert.equal(await mode(), 'ask');
    await js(`Array.from(document.querySelectorAll('.workspace-link')).find(e => e.textContent !== 'second-workspace').click()`);
    await expect(`document.querySelectorAll('.run-link').length === 3`, 'Could not return to first workspace');
    assert.equal(await mode(), 'full');
    const historyFile = path.join(app.getPath('userData'), 'workbench.json');
    const history = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
    assert.equal(history.selected, fs.realpathSync(dir));
    assert.deepEqual(history.runs.map(r => r.status), ['done', 'stopped', 'done']);
    assert.deepEqual(history.runs.map(r => r.permissions), ['full', 'ask', 'ask']);
    assert.ok(history.runs[0].events.some(e => e.type === 'command'));
    assert.ok(!history.runs[0].events.some(e => e.type === 'approval'));
    assert.ok(!JSON.stringify(history).includes('only-a-test-value'));
    assert.equal(fs.statSync(historyFile).mode & 0o777, 0o600);
    await win.webContents.reload();
    await expect(`document.querySelectorAll('.run-link').length === 3 && document.querySelectorAll('.workspace-link.active').length === 1`, 'Workspace or task history not restored');
    assert.equal(await mode(), 'full');
    await changeMode('ask');
    await expect(`document.getElementById('permission-mode').value === 'ask' && !document.getElementById('permission-mode').disabled`, 'Revocation failed');
    await js(`Array.from(document.querySelectorAll('.run-link')).find(e => e.textContent.includes('Update hello.txt')).click()`);
    await expect(`document.getElementById('feed').textContent.includes('Updated hello.txt.') && document.getElementById('feed').textContent.includes('The file now contains updated.')`, 'Whole conversation not restored');
    const action = name => js(`{
      const row = document.querySelector('.run-link.current').parentElement;
      row.querySelector('.conversation-actions').open = true;
      row.querySelector('[data-conversation-action="${name}"]').click();
    }`);
    await action('rename');
    await js(`document.getElementById('rename-input').value = 'Renamed conversation'; document.getElementById('rename-form').requestSubmit()`);
    await expect(`document.querySelector('.run-link.current').textContent.includes('Renamed conversation')`, 'Rename did not reach the sidebar');
    await action('fork');
    await expect(`document.querySelectorAll('.run-link').length === 4 && document.querySelector('.run-link.current').textContent.includes('(Fork)') && !document.getElementById('new-task').disabled`, 'Fork was not created');
    const fork = JSON.parse(fs.readFileSync(database, 'utf8')).runs[0];
    assert.equal(fork.forkedFrom, sessionId);
    const context = id => path.join(app.getPath('userData'), 'contexts', id, 'context.json');
    const originalContext = fs.readFileSync(context(sessionId), 'utf8');
    assert.deepEqual(JSON.parse(fs.readFileSync(context(fork.id), 'utf8')), JSON.parse(originalContext));
    await expect(`document.getElementById('model-label').textContent.includes('fixture-mock')`, 'Model not available in the fork');
    await js(`document.getElementById('task').value = 'Only on the fork'; document.getElementById('composer').requestSubmit()`);
    await expect(`document.getElementById('feed').textContent.includes('Only on the fork') && document.getElementById('stop').hidden`, 'Fork follow-up did not finish');
    assert.equal(fs.readFileSync(context(sessionId), 'utf8'), originalContext);
    assert.match(fs.readFileSync(context(fork.id), 'utf8'), /Only on the fork/);
    dialog.showMessageBox = async () => ({ response: 0 });
    await action('delete');
    await expect(`!document.getElementById('new-task').disabled`, 'Delete cancellation did not finish');
    assert.equal(await js(`document.querySelectorAll('.run-link').length`), 4);
    dialog.showMessageBox = async () => ({ response: 1 });
    await action('delete');
    await expect(`document.querySelectorAll('.run-link').length === 3`, 'Fork was not removed');
    assert.equal(fs.existsSync(context(fork.id)), false);
    assert.equal(fs.existsSync(context(sessionId)), true);
    assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'updated\n');
    dialog.showMessageBox = async () => ({ response: 1 });
    await js(`document.getElementById('settings').click(); document.querySelector('[data-settings=general]').click(); document.getElementById('clear-history').click()`);
    await expect(`document.getElementById('history-feedback').textContent.includes('cleared')`, 'History clear was not applied');
    assert.equal(JSON.parse(fs.readFileSync(historyFile, 'utf8')).runs.length, 0);
    console.log('Desktop E2E passed');
    code = 0;
  } catch (err) { console.error(err); }
  finally {
    if (server) server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    app.exit(code);
  }
};

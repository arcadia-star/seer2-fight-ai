import { loadWorkspaceFromArg, loadStaticConfigFromArg } from '../shared/data-loader.mjs';
/**
 * dom.test.mjs —— 在 jsdom 里跑真实的端到端流程
 * 运行：node tests/dom.test.mjs
 *
 * 覆盖：应用启动 → 加载 demo.json → 四个标签页切换 →
 *       定义库改动作限定事件 → 词条里写代码并触发补全与拦截 → 技能里填参看渲染
 */
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { allEffects, effectsOfKind, createEffect, effectsForObject, effectDescription, effectKind } from '../client/src/model.js';
import { matchesSearch } from '../client/src/ui/dom.js';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexHtml = fs.readFileSync(path.join(root, 'client', 'index.html'), 'utf8');
const demo = JSON.stringify(loadWorkspaceFromArg(path.join(root, 'client', 'data')));
const staticConfigJson = JSON.stringify(loadStaticConfigFromArg(path.join(root, 'client', 'data')));

/* ---------------- 搭 jsdom 环境 ---------------- */

const shell = indexHtml.replace(/<script[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(shell, { url: 'http://127.0.0.1:5178/', pretendToBeVisual: true, storageQuota: 50_000_000 });
const { window } = dom;

window.confirm = () => true;
window.alert = () => {};
window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {};
// 下载用的是 <a download> + click()，jsdom 会尝试导航到 blob:，这里挡掉
window.HTMLAnchorElement.prototype.click = function click() {};

globalThis.window = window;
globalThis.document = window.document;
globalThis.Node = window.Node;
globalThis.HTMLElement = window.HTMLElement;
globalThis.localStorage = window.localStorage;
globalThis.Blob = window.Blob;
globalThis.Event = window.Event;
globalThis.FileReader = window.FileReader;
// Node 自带的 URL.createObjectURL 不接受 jsdom 的 Blob，测试里统一挡掉
globalThis.URL.createObjectURL = () => 'blob:test';
globalThis.URL.revokeObjectURL = () => {};
globalThis.fetch = async (url) => {
  if (url === '/data/static-config.json') {
    return { ok: true, status: 200, text: async () => staticConfigJson, json: async () => JSON.parse(staticConfigJson) };
  }
  assert.equal(url, '/data/demo.json', '启动只应请求 JSON 示例');
  return { ok: true, status: 200, text: async () => demo, json: async () => JSON.parse(demo) };
};

/* ---------------- 断言工具 ---------------- */

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const click = (el) => {
  assert.ok(el, '要点击的元素不存在');
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
};
const type = (el, value) => {
  assert.ok(el, '要输入的元素不存在');
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
};
const change = (el, value) => {
  assert.ok(el, '要修改的元素不存在');
  el.value = value;
  el.dispatchEvent(new window.Event('change', { bubbles: true }));
};

/* ---------------- 启动应用 ---------------- */

console.log('启动：');
const { store } = await import('../client/src/store.js');
const currentEffects = workspace => effectsOfKind(workspace, store.ui.effectKindFilter);
await import('../client/src/ui/app.js');
await tick(400);

await check('搜索支持且、或组合，且的优先级高于或', () => {
  for (const [text, query, expected] of [
    ['消耗印记', '消耗&印记', true], ['消耗体力', '消耗&印记', false],
    ['清空', '消耗&印记|清空', true], ['印记', '消耗&印记|清空', false],
    ['消耗', '消耗|清空&自身', true], ['清空', '消耗|清空&自身', false],
    ['清空自身', '消耗|清空&自身', true],
    ['SKILL:10001 强化自身', ' skill:10001 & 强化 | 清空 ', true],
    ['消耗印记', '|消耗&&印记|&', true], ['无关', '|消耗&&印记|&', false],
    ['任意', ' | & ', true], [null, null, true], [null, '消耗', false],
  ]) assert.equal(matchesSearch(text, query), expected, String(query) + ' in ' + text);
});

await check('应用启动后从 demo.json 加载定义库', () => {
  const s = store.stats();
  assert.ok(s.hooks >= 6, `事件数 ${s.hooks}`);
  assert.ok(s.functions >= 3, `函数数 ${s.functions}`);
  assert.ok(s.effects === allEffects(JSON.parse(demo)).length, `词条数 ${s.effects}`);
  assert.ok(s.objects > 50, `技能/印记数 ${s.objects}`);
  assert.ok(s.blocks >= 16, `代码块数 ${s.blocks}`);
});

await check('状态栏显示统计信息', () => {
  const text = $('#status-stats').textContent;
  assert.match(text, /事件 \d+/);
  assert.match(text, /词条 \d+/);
});

await check('开发模式开关默认关闭并提示刷新恢复文件', () => {
  assert.equal(store.isDeveloperMode(), false);
  assert.equal($('#btn-developer-mode').textContent, '开发模式：关闭');
  assert.match($('#btn-developer-mode').title, /demo\.json/);
});

await check('默认停在定义库，且列出事件', () => {
  assert.equal(store.ui.view, 'defs');
  assert.equal(window.location.hash, '#hooks');
  const items = $$('#view .list .list-item');
  assert.ok(items.length >= 6, `列表项 ${items.length}`);
  assert.ok($('#view .panel-head h2').textContent.includes('事件'));
});

await check('子页 hash 可直达，旧地址和简写地址可兼容', () => {
  window.location.hash = '#defs/functions';
  window.dispatchEvent(new window.Event('hashchange'));
  assert.equal(store.ui.defTab, 'functions');
  assert.equal(window.location.hash, '#functions');
  assert.match($('#view .panel-head h2').textContent, /函数/);

  window.location.hash = '#objects/buff';
  window.dispatchEvent(new window.Event('hashchange'));
  assert.equal(store.ui.objectKindFilter, 'buff');
  assert.equal(window.location.hash, '#buffs');

  window.location.hash = '#hooK';
  window.dispatchEvent(new window.Event('hashchange'));
  assert.equal(store.ui.defTab, 'hooks');
  assert.equal(window.location.hash, '#hooks');

  window.location.hash = '#defs';
  window.dispatchEvent(new window.Event('hashchange'));
  assert.equal(window.location.hash, '#hooks');
});

await check('网页设置只在本地保存，默认模型和提示词可编辑', () => {
  click($('[data-view="settings"]'));
  assert.equal(window.location.hash, '#settings');
  assert.deepEqual($$('.settings-page .card:first-child .field > label').slice(0, 2).map((node) => node.textContent), ['Base URL', 'API Key']);
  assert.ok($$('.settings-page .btn').some((btn) => btn.textContent === '自动检测'));
  const inputFor = (label) => $$('.settings-page .field').find((node) => node.querySelector('label')?.textContent === label)?.querySelector('input, select, textarea');
  assert.equal(inputFor('模型名').value, 'gpt-5.6-luna');
  assert.equal(inputFor('流式输出').checked, true);
  assert.equal(inputFor('推理摘要').value, '');
  type(inputFor('Base URL'), 'http://example.invalid/v1');
  type(inputFor('API Key'), 'test-ui-key');
  assert.match($('.settings-prompt').value, /{{object}}/);
  click($$('.settings-page .btn').find((btn) => btn.textContent === '保存设置'));
  assert.ok(!store.exportJson().includes('test-ui-key'));
  click($('[data-def-tab="hooks"]'));
});

/* ---------------- 定义库 ---------------- */

console.log('定义库（Part 1 / Part 2）：');

await check('切到函数列表，能找到 dealHurt', () => {
  const actionTab = $('[data-def-tab="functions"]');
  click(actionTab);
  const texts = $$('#view .list .list-item').map((el) => el.textContent);
  assert.ok(texts.some((t) => t.includes('dealHurt')), texts.slice(0, 5).join(' | '));
  type($('#view .search-input'), 'dealHurt');
  click($$('#view .list .list-item')[0]);
  assert.equal($('#view .search-input').value, 'dealHurt');
  click($('[data-def-tab="hooks"]'));
  assert.equal($('#view .search-input').value, '');
  type($('#view .search-input'), 'onPetAttr');
  click($('[data-def-tab="functions"]'));
  assert.equal($('#view .search-input').value, 'dealHurt');
  click($('[data-def-tab="hooks"]'));
  assert.equal($('#view .search-input').value, 'onPetAttr');
  type($('#view .search-input'), '');
  click($('[data-def-tab="functions"]'));
  type($('#view .search-input'), '');
});

await check('函数名单在弹窗中编辑，白名单和黑名单互斥', async () => {
  const original = structuredClone(store.ws.functions.find((f) => f.code === 'dealHurt'));
  const current = () => store.ws.functions.find((f) => f.code === 'dealHurt');
  const openEditor = () => click($$('#view .card-head .btn').find((b) => b.textContent === '编辑'));
  const save = () => click($$('.modal-foot .btn').find((b) => b.textContent === '保存'));
  click($$('#view .list .list-item').find((el) => el.textContent.includes('dealHurt')));
  try {
    openEditor();
    change($('.modal select'), 'whitelist');
    click($('.modal .ms-trigger'));
    const rows = $$('.modal .allowed-hooks input[type="checkbox"]');
    assert.ok(rows.length > 1);
    for (const box of rows) if (box.checked !== (box.value === 'onSkillDefault')) click(box);
    assert.equal($('.modal .ms-popup').hidden, false, '勾选后下拉应保持打开');
    assert.deepEqual(current().allowedHooks, original.allowedHooks, '保存前不应修改函数');
    save();
    assert.deepEqual(current().allowedHooks, ['onSkillDefault']);
    assert.deepEqual(current().blockedHooks, []);
    assert.equal(current().hookFilterMode, 'whitelist');

    openEditor();
    change($('.modal select'), 'blacklist');
    const blocked = $('.modal .allowed-hooks input[value="onSkillDefault"]');
    click(blocked);
    save();
    assert.deepEqual(current().allowedHooks, []);
    assert.deepEqual(current().blockedHooks, ['onSkillDefault']);
    assert.equal(current().hookFilterMode, 'blacklist');
    const { functionAllowedInHook } = await import('../client/src/model.js');
    assert.equal(functionAllowedInHook(current(), 'onSkillDefault'), false);
    assert.equal(functionAllowedInHook(current(), 'onTurnStart'), true);

    openEditor();
    change($('.modal select'), 'none');
    save();
    assert.deepEqual(current().allowedHooks, []);
    assert.deepEqual(current().blockedHooks, []);
    assert.equal(current().hookFilterMode, 'none');
  } finally {
    $('.modal-overlay')?.querySelector('.modal-close')?.click();
    store.update((ws) => Object.assign(ws.functions.find((f) => f.code === 'dealHurt'), original), { label: '还原函数名单' });
  }
});

await check('改限定事件后，越权调用在代码诊断里被拦截', async () => {
  // 直接验证模型层：限定成 onSkillDefault 后，在 onTurnStart 里调用应报错
  const { validateBlock } = await import('../client/src/model.js');
  const effect = allEffects(store.ws).find((e) => (e.blocks || []).some((b) => b.hookCode));
  const originalAllowed = [...store.ws.functions.find((x) => x.code === 'dealHurt').allowedHooks];
  store.update((ws) => {
    ws.functions.find((x) => x.code === 'dealHurt').allowedHooks = ['onSkillDefault'];
  }, { label: '限定' });
  const diags = validateBlock(store.ws, effect, { code: 'dealHurt(self,oppo,10,buff)', hookCode: 'onTurnStart', hookArgs: {} });
  assert.ok(diags.some((d) => /只能用于事件/.test(d.message)), JSON.stringify(diags));
  // 还原
  store.update((ws) => {
    const a = ws.functions.find((x) => x.code === 'dealHurt');
    a.allowedHooks = originalAllowed;
  }, { label: '还原' });
});

const PARAM_HEAD = ['key', '默认值', '枚举值（后面是各自被引用的次数）'];

await check('参数行内显示 key + 每个枚举值各自被引用的次数（徽标）', async () => {
  click($('[data-def-tab="hooks"]'));
  await tick(30);
  click($$('#view .list .list-item').find((el) => el.textContent.includes('onPetAttr')));
  await tick(30);
  const head = $$('#view .params-head span').map((s) => s.textContent).filter(Boolean);
  assert.deepEqual(head, PARAM_HEAD, head.join(' | '));
  const rows = $$('#view .params .param-row');
  assert.ok(rows.length >= 2, `onPetAttr 应有 2 行参数，实际 ${rows.length}`);
  assert.equal(rows[0].querySelectorAll('input, select').length, 0, '行内不该再有输入控件');
  assert.match(rows[0].textContent, /target/, rows[0].textContent);
  const items = [...rows[0].querySelectorAll('.value-item')];
  assert.deepEqual(items.map((el) => el.querySelector('.mono').textContent), ['self', 'oppo', 'selfTeam', 'oppoTeam', 'any'], '应逐个写出枚举值');
  // 每个值后面的徽标 = 这个值自己被引用的次数（只算这个参数所属的事件）
  const { paramValueUsage } = await import('../client/src/model.js');
  const hook = store.ws.hooks.find((x) => x.code === 'onPetAttr');
  const counts = paramValueUsage(store.ws, 'hooks', hook, hook.params[0]);
  assert.ok(counts.self > 0, `onPetAttr 的 target=self 应该被用过，实际 ${counts.self}`);
  assert.equal(items[0].querySelector('.value-count').textContent, String(counts.self));
  assert.equal(items[1].querySelector('.value-count').textContent, String(counts.oppo));
});

await check('扩展定义子页可新建扩展函数并编辑实现代码', () => {
  const previousFunctions = structuredClone(store.ws.extendedFunctions);
  click($('[data-extension-tab="functions"]'));
  assert.equal(store.ui.extensionTab, 'functions');
  assert.match($('#view .panel-head h2').textContent, /扩展函数/);
  click($$('#view .panel-head .btn').find((btn) => btn.textContent === '+ 新建'));
  const current = () => store.ws.extendedFunctions.find((fn) => fn.id === store.ui.selectedExtendedFunctionId);
  assert.equal(current().code, 'newExtendedFunction');
  click($$('#view .card-head .btn').find((btn) => btn.textContent === '编辑' && btn.closest('.card')?.textContent.includes('实现代码')));
  assert.equal($('.modal .hook-select'), null, '扩展函数实现不应选择事件');
  type($('.modal .ce-input'), 'changeAttr(add,1)');
  click($$('.modal-foot .btn').find((btn) => btn.textContent === '保存'));
  assert.equal(current().implementation, 'changeAttr(add,1)');
  assert.ok($('#view .card pre.preview'));
  click($('[data-extension-tab="effects"]'));
  assert.equal(store.ui.extensionTab, 'effects');
  assert.match($('#view .panel-head h2').textContent, /词条库/);
  store.update((workspace) => { workspace.extendedFunctions = previousFunctions; }, { label: '还原扩展函数' });
});

/* ---------------- 词条 ---------------- */

console.log('词条（Part 3）：');

await check('切到词条页并选中第一条', () => {
  click($('[data-view="effects"]'));
  const items = $$('#view .list .list-item');
  assert.equal(Number($('#view .list').dataset.totalItems), currentEffects(JSON.parse(demo)).length);
  const rows = $$('#view .list .virtual-list-row');
  assert.ok(items.length > 0, '可视词条列表不为空');
  assert.ok(rows.length > 0 && rows.length < 40, `可视词条行 ${rows.length}`);
  assert.ok(rows.length < Number($('#view .list').dataset.totalRows), '未一次性渲染全部词条行');
  const parameterized = currentEffects(store.ws).find(effect => effect.params.some(param => param.key === 'X'));
  type($('#view .search-input'), parameterized.name);
  click($(`#view .list [data-effect-key="${parameterized.key}"]`));
  assert.equal($('#view .search-input').value, parameterized.name);
  type($('#view .search-input'), '');
  assert.equal($('#view .ce-input'), null, '实现应只读展示');
});

await check('词条库恢复直接编辑名称、参数表、代码块', () => {
  const titles = $$('#view .card-head h3').map((h) => h.textContent);
  assert.ok(titles.some((t) => t.includes('参数模式')), titles.join(' | '));
  assert.ok(titles.some((t) => t.includes('事件 + 代码')), titles.join(' | '));
  assert.ok($('#view .effect-block-card pre'), '缺少只读代码');
});

await check('词条搜索忽略分组，匹配结果保留树状分组与折叠', () => {
  type($('#view .search-input'), '消耗&印记|清空');
  assert.equal(Number($('#view .list').dataset.totalItems), currentEffects(store.ws).filter(effect => {
    const text = `${effect.key || ''} ${effectDescription(effect)}`;
    return text.includes('消耗') && text.includes('印记') || text.includes('清空');
  }).length);
  type($('#view .search-input'), '消耗|清空&自身');
  assert.equal(Number($('#view .list').dataset.totalItems), currentEffects(store.ws).filter(effect => {
    const text = `${effect.key || ''} ${effectDescription(effect)}`;
    return text.includes('消耗') || text.includes('清空') && text.includes('自身');
  }).length);
  type($('#view .search-input'), '概率变化');
  assert.equal(Number($('#view .list').dataset.totalItems), 0, '仅分组名匹配时不显示词条');
  type($('#view .search-input'), '强化自身');
  const group = $('#view .effect-outcome-card[data-effect-outcome]');
  assert.ok(group, '缺少效果聚合');
  const outcomeKey = group.dataset.effectOutcome;
  const currentGroup = () => $$('#view [data-effect-outcome]').find(toggle => toggle.dataset.effectOutcome === outcomeKey);
  const matchedEffectCount = currentEffects(store.ws).filter(effect =>
    `${effect.key || ''} ${effectDescription(effect)}`.includes('强化自身')).length;
  assert.equal(Number($('#view .list').dataset.totalItems), matchedEffectCount);
  assert.equal(group.hasAttribute('aria-expanded'), false, '效果卡片直接显示条件标签');
  const tag = group.querySelector('.effect-condition-tag');
  const selectedKey = tag.dataset.effectKey;
  click(tag);
  assert.equal(store.ui.selectedEffectId, selectedKey);
  assert.ok($(`#view .effect-condition-tag[data-effect-key="${selectedKey}"]`).classList.contains('active'));
  type($('#view .search-input'), '');
  type($('#view .search-input'), '强化自身');
  assert.ok(currentGroup().querySelector('.effect-condition-tag'), '重新搜索后条件仍作为标签展示');
  type($('#view .search-input'), '');
});

await check('代码输入触发补全弹窗，且被限定事件拦下的动作标记为 blocked', async () => {
  click([...$('#view .effect-block-card').querySelectorAll('.btn')].find((b) => b.textContent === '编辑'));
  // 换一个不允许 changeAttr 的事件，确保能观察到 blocked
  const hookSelect = $('.modal .hook-select');
  if (hookSelect) change(hookSelect, 'onSkillDefault');
  const ta2 = $('.modal .ce-input');
  type(ta2, 'a');
  ta2.setSelectionRange(1, 1);
  await tick(80);
  const popup = $('.modal .ce-complete');
  assert.equal(popup.hidden, false, '补全弹窗应显示');
  const rows = [...popup.querySelectorAll('.ce-complete-item')];
  assert.ok(rows.length > 0, '补全项为空');
  const changeAttrRow = rows.find((r) => r.querySelector('.c-label').textContent === 'changeAttr');
  assert.ok(changeAttrRow, '补全列表里应有 changeAttr');
  assert.ok(changeAttrRow.classList.contains('blocked'), 'changeAttr 在 onSkillDefault 里应被标灰');
  const dealHurtRow = rows.find((r) => r.querySelector('.c-label').textContent === 'dealHurt');
  assert.ok(dealHurtRow && !dealHurtRow.classList.contains('blocked'), 'dealHurt 不应被限制');
});

await check('诊断面板报出越权动作', async () => {
  const ta = $('.modal .ce-input');
  type(ta, 'changeAttr(add,5)');
  await tick(320);
  const diagText = $('.modal .ce-diag').textContent;
  assert.match(diagText, /只能用于事件|onPetAttr/, diagText);
  click($$('.modal-foot .btn').find((b) => b.textContent === '取消'));
});

await check('词条实现弹窗保存、取消与参数补全', async () => {
  const effect = () => allEffects(store.ws).find((e) => e.key === store.ui.selectedEffectId);
  const before = structuredClone(effect().blocks);
  click([...$('#view .effect-block-card').querySelectorAll('.btn')].find((b) => b.textContent === '编辑'));
  type($('.modal .ce-input'), '$');
  $('.modal .ce-input').setSelectionRange(1, 1);
  assert.equal($('.modal .ce-complete').hidden, true, '符号不触发自动提示');
  $('.modal .ce-input').dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true }));
  await tick(80);
  assert.deepEqual($$('.modal .ce-complete .c-label').map(label => label.textContent).sort(),
    effect().params.map(param => `$${param.key}`).sort(), '提示当前词条的参数，不依赖默认选中项或参数名');
  assert.deepEqual(effect().blocks, before);
  click($$('.modal-foot .btn').find((b) => b.textContent === '取消'));
  assert.deepEqual(effect().blocks, before);
  click($$('#view .btn').find((b) => b.textContent === '+ 添加事件代码块'));
  type($('.modal .ce-input'), '// 新实现');
  assert.deepEqual(effect().blocks, before);
  click($$('.modal-foot .btn').find((b) => b.textContent === '保存'));
  assert.equal(effect().blocks.length, before.length + 1);
  assert.equal(effect().blocks.at(-1).code, '// 新实现');
  assert.equal($('#view .ce-input'), null);
  store.undo();
  assert.deepEqual(effect().blocks, before);
});

/* ---------------- 技能 / 印记 ---------------- */

console.log('技能与印记（Part 4）：');

await check('效果应用子导航切换技能与印记', () => {
  click($('[data-kind="buff"]'));
  assert.equal(store.ui.objectKindFilter, 'buff');
  assert.ok($('[data-kind="buff"]').classList.contains('active'));
  assert.equal($('#view .seg'), null);
  assert.equal(Number($('#view .list').dataset.totalRows), store.ws.objects.filter((o) => o.kind === 'buff').length);
  assert.ok($$('#view .list-item').length < 40);
  click($('[data-kind="skill"]'));
  assert.equal(store.ui.objectKindFilter, 'skill');
  assert.ok($('[data-kind="skill"]').classList.contains('active'));
  assert.equal(Number($('#view .list').dataset.totalRows), store.ws.objects.filter((o) => o.kind === 'skill').length);
  assert.ok($$('#view .list-item').length < 40);
});

await check('切到技能页，实例与渲染文本都在', () => {
  click($('[data-view="objects"]'));
  const items = $$('#view .list .list-item');
  assert.ok(items.length > 0 && items.length < 40, `可视对象列表 ${items.length}`);
  click(items[0]);
  assert.ok($('#view .preview'), '缺少渲染预览');
  const text = $$('#view .preview')[0].textContent;
  assert.ok(text.length > 0, '渲染文本为空');
});

await check('文本预览标出印记名称并高亮行尾注释', () => {
  const buff = store.ws.objects.find((o) => o.key === 'buff:01006');
  assert.ok(buff);
  store.update((ws) => {
    ws.objects.find((o) => o.key === store.ui.selectedObjectId).effects.push({
      hookCode: 'onSkillDefault', hookArgs: {}, code: 'oppo.removeBuff(buff:01006)',
    });
  }, { label: '测试印记注释' });
  const output = $$('#view .preview').at(-1);
  assert.ok(output.textContent.includes(`oppo.removeBuff(buff:01006)//buff:01006 ${buff.name}`));
  assert.ok([...output.querySelectorAll('.preview-comment')].some((node) => node.textContent === `//buff:01006 ${buff.name}`));
  store.undo();
});

await check('AI 建议确认前不写入，应用后清除人工确认', async () => {
  const candidate = store.ws.objects.find((object) => object.kind === 'skill' && !object.effects.some((item) => item.effect === 'sure_hit'));
  assert.ok(candidate);
  const selectedBefore = store.ui.selectedObjectId;
  store.setUi({ selectedObjectId: candidate.key });
  store.update((ws) => { ws.objects.find((object) => object.key === candidate.key).reviewed = true; }, { label: '测试人工确认' });
  const current = () => store.ws.objects.find((object) => object.key === candidate.key);
  const before = current().effects.length;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/openai/v1/chat/completions');
    const request = JSON.parse(options.body);
    assert.equal(request.model, 'gpt-5.6-luna');
    assert.equal(request.stream, true);
    assert.match(request.messages[0].content, /sure_hit/);
    const reply = '{"suggestions":[{"effect":"sure_hit","args":{},"reason":"符合必中描述"}]}';
    const event = (type, delta) => `data: ${JSON.stringify({ type, delta })}\n\n`;
    return new Response(event('response.reasoning_summary_text.delta', '已检查现有词条') + event('response.output_text.delta', reply), {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  try {
    click($$('#view .card-head .btn').find((btn) => btn.textContent === 'AI 补全'));
    await tick(30);
    assert.ok($('.modal .ai-suggestion'));
    assert.match($$('.modal details').find((node) => node.querySelector('summary')?.textContent === '思考摘要')?.textContent || '', /已检查现有词条/);
    assert.equal(current().effects.length, before);
    click($$('.modal-foot .btn').find((btn) => btn.textContent === '添加所选建议'));
    assert.equal(current().effects.length, before + 1);
    assert.equal(current().effects.at(-1).effect, 'sure_hit');
    assert.equal(current().reviewed, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    $('.modal')?.querySelector('.modal-close')?.click();
    store.undo();
    store.undo();
    store.setUi({ selectedObjectId: selectedBefore });
  }
});

await check('技能平铺展示，唯一标识带 skill: 前缀且不显示分组控件', () => {
  const skills = store.ws.objects.filter((o) => o.kind === 'skill');
  assert.equal(Number($('#view .list').dataset.totalRows), skills.length);
  assert.ok($$('#view .list-item').length < 40);
  assert.equal($('#view .skill-group'), null);
  assert.equal($$('#view .panel-head .btn').filter((b) => /展示所有|折叠所有/.test(b.textContent)).length, 0);
  assert.ok(skills.every((skill) => /^skill:\d+$/.test(skill.key) && !('group' in skill)));
  type($('#view .search-input'), skills[0].key);
  assert.ok($$('#view .list-item').length >= 1);
  click($$('#view .list-item')[0]);
  assert.equal($('#view .search-input').value, skills[0].key);
  click($('[data-kind="buff"]'));
  assert.equal($('#view .search-input').value, '');
  type($('#view .search-input'), 'buff:0002');
  click($('[data-kind="skill"]'));
  assert.equal($('#view .search-input').value, skills[0].key);
  click($('[data-kind="buff"]'));
  assert.equal($('#view .search-input').value, 'buff:0002');
  type($('#view .search-input'), '');
  click($('[data-kind="skill"]'));
  type($('#view .search-input'), '');
});

await check('点击技能后可连续用上下键切换，并保持列表焦点', () => {
  const items = $$('#view .object-list-panel .list-item');
  assert.ok(items.length > 2);
  click(items[0]);
  assert.equal(document.activeElement, $('#view .object-list-panel .list-item.active'));
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.equal(store.ui.selectedObjectId, items[1].querySelector('.badge').textContent);
  assert.equal(document.activeElement, $('#view .object-list-panel .list-item.active'));
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.equal(store.ui.selectedObjectId, items[2].querySelector('.badge').textContent);
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  assert.equal(store.ui.selectedObjectId, items[1].querySelector('.badge').textContent);
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  assert.equal(store.ui.selectedObjectId, items[0].querySelector('.badge').textContent);
});

await check('虚拟技能列表滚到底、跨窗口上下键和切换子页恢复可见内容', async () => {
  const skills = store.ws.objects.filter((o) => o.kind === 'skill');
  type($('#view .search-input'), '');
  const scroller = $('#view .object-list-panel .panel-body');
  scroller.scrollTop = 0;
  scroller.dispatchEvent(new Event('virtual-list-refresh'));
  click($('#view .list-item'));
  for (let i = 0; i < 40; i++) {
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(store.ui.selectedObjectId, skills[i + 1].key);
    assert.equal(document.activeElement.dataset.objectKey, skills[i + 1].key);
  }
  assert.ok(scroller.scrollTop > 0);
  assert.ok($$('#view .list-item').length < 40);
  scroller.scrollTop = skills.length * 44 - 594;
  scroller.dispatchEvent(new Event('scroll'));
  await tick(30);
  const last = $$('#view .list-item').at(-1);
  assert.equal(last.dataset.objectKey, skills.at(-1).key);
  click(last);
  const savedTop = scroller.scrollTop;
  click($('[data-kind="buff"]'));
  click($('[data-kind="skill"]'));
  assert.equal($('#view .object-list-panel .panel-body').scrollTop, savedTop);
  assert.equal($('#view .list-item.active').dataset.objectKey, skills.at(-1).key);
  assert.ok($$('#view .list-item').length < 40);
  type($('#view .search-input'), skills[0].key);
  assert.equal($('#view .object-list-panel .panel-body').scrollTop, 0);
  assert.ok($('#view .list-item').textContent.includes(skills[0].key));
  type($('#view .search-input'), '');
  click($('#view .list-item'));
});

await check('人工确认自动跳到窗口外的下一未确认技能', () => {
  const originalSelected = store.ui.selectedObjectId;
  store.update((ws) => {
    const skills = ws.objects.filter((o) => o.kind === 'skill');
    skills.slice(1, 100).forEach((skill) => skill.reviewed = true);
    delete skills[0].reviewed;
    delete skills[100].reviewed;
  });
  const skills = store.ws.objects.filter((o) => o.kind === 'skill');
  click($('#view .list-item'));
  click($('#view .card-head .review-toggle'));
  assert.equal(store.ui.selectedObjectId, skills[100].key);
  assert.equal($('#view .list-item.active').dataset.objectKey, skills[100].key);
  assert.ok($('#view .object-list-panel .panel-body').scrollTop > 0);
  store.undo();
  store.setUi({ selectedObjectId: originalSelected });
  type($('#view .search-input'), '');
});

await check('技能排序按钮按 key 的字符顺序排序，右侧标题匹配类别', () => {
  assert.equal($$('#view .panel-head h2')[1].textContent, '技能配置');
  store.update((ws) => {
    const first = ws.objects.findIndex((object) => object.kind === 'skill');
    ws.objects[first].key = 'skill:2';
    ws.objects[first + 1].key = 'skill:10';
  });
  click($$('#view .panel-head .btn').find((item) => item.textContent.includes('排序')));
  const keys = store.ws.objects.filter((object) => object.kind === 'skill').map((object) => object.key);
  assert.deepEqual(keys, [...keys].sort((a, b) => a.localeCompare(b)));
  assert.ok(keys.indexOf('skill:10') < keys.indexOf('skill:2'));
  store.undo();
  store.undo();
});

await check('编辑 key 时拒绝重复值并保持对象选中', () => {
  click($('#view .list-item'));
  const originalKey = store.ui.selectedObjectId;
  click($$('#view .card-head .btn').find((item) => item.textContent === '编辑'));
  const keyInput = $$('.modal-body input[type="text"]')[1];
  type(keyInput, 'skill:10002');
  click($$('.modal-foot .btn').find((item) => item.textContent === '保存'));
  assert.ok($('.modal'));
  const unusedKey = 'skill:999999';
  assert.ok(!store.ws.objects.some((object) => object.key === unusedKey));
  type(keyInput, unusedKey);
  click($$('.modal-foot .btn').find((item) => item.textContent === '保存'));
  assert.equal($('.modal'), null);
  assert.equal(store.ui.selectedObjectId, unusedKey);
  assert.ok(store.ws.objects.some((object) => object.key === unusedKey));
  store.undo();
  store.setUi({ selectedObjectId: originalKey });
});

await check('纹章与特性标识带前缀，纹章不展示 NumbersID', () => {
  click($('[data-kind="emblem"]'));
  click($('#view .list-item'));
  assert.match($('#view .list-item .badge').textContent, /^emblem:\d+$/);
  assert.equal($('#view .field-grid').textContent.includes('NumbersID'), false);
  click($('#view .card-head .btn'));
  assert.equal($('.modal-body').textContent.includes('NumbersID'), false);
  click($$('.modal-foot .btn').find((item) => item.textContent === '取消'));
  click($('[data-kind="feature"]'));
  assert.match($('#view .list-item .badge').textContent, /^feature:\d+$/);
  click($('[data-kind="buff"]'));
  assert.match($('#view .list-item .badge').textContent, /^buff:\d{4,}$/);
  assert.ok(store.ws.objects.some((object) => object.kind === 'buff' && object.key === 'buff:00002'));
  click($('[data-kind="skill"]'));
});

await check('效果应用实例弹窗保存后只读，取消不修改', () => {
  click($('[data-kind="skill"]'));
  // 技能示例效果为空，建立明确的编辑测试数据。
  store.update((ws) => {
    const effect = ws.skillEffects.find((e) => e.params.length && e.params[0].type === 'default');
    ws.objects.find((o) => o.kind === 'skill').effects.push({ effect: effect.key, args: { [effect.params[0].key]: '1' } });
  });
  const suitable = store.ws.objects.find((o) => o.effects.some((item) => item.effect && allEffects(store.ws).find((e) => e.key === item.effect)?.params.length));
  store.setUi({ selectedObjectId: suitable.key });
  const instanceIndex = suitable.effects.findIndex((item) => item.effect);
  const original = structuredClone(suitable.effects[instanceIndex]);
  const read = () => store.ws.objects.find((o) => o.key === suitable.key).effects[instanceIndex];
  const edit = () => click([...$('#view .instance-card').querySelectorAll('.btn')].find((b) => b.textContent === '编辑'));
  edit();
  const inputs = $$('.modal-body input').filter((el) => el.type === 'number');
  type(inputs[0], '999');
  assert.deepEqual(read(), original);
  click($$('.modal-foot .btn').find((b) => b.textContent === '取消'));
  assert.deepEqual(read(), original);
  edit();
  type($$('.modal-body input').filter((el) => el.type === 'number')[0], '999');
  click($$('.modal-foot .btn').find((b) => b.textContent === '保存'));
  const updated = read();
  assert.ok(Object.values(updated.args).includes('999'));
  assert.equal($('.modal'), null);
  const card = $('#view .instance-card');
  assert.ok(card);
  assert.equal(card.querySelector('input, select'), null);
});

await check('树状弹窗搜索并引用词条，保存前不落盘', () => {
  const before = store.ws.objects.find((o) => o.key === store.ui.selectedObjectId).effects.filter((item) => item.effect).length;
  click($$('#view .btn').find((b) => b.textContent === '+ 引用词条'));
  assert.ok($('.modal .list-item, .modal .effect-group-toggle'), '引用弹窗按可视区域渲染词条或效果聚合');
  assert.equal($('.instance-editor-layout').children.length, 2);
  assert.ok($('.instance-editor-tree'), '左侧词条树可独立滚动');
  assert.ok($('.instance-editor-pane-right'), '右侧参数表单可独立滚动');
  type($('.modal-body input'), '消耗&印记|清空');
  const availableObject = store.ws.objects.find(o => o.key === store.ui.selectedObjectId);
  assert.equal(Number($('.instance-editor-tree').dataset.totalItems), effectsForObject(store.ws, availableObject).filter(effect => {
    const text = `${effect.key || ''} ${effectDescription(effect)}`;
    return text.includes('消耗') && text.includes('印记') || text.includes('清空');
  }).length);
  type($('.modal-body input'), '概率变化');
  assert.equal(Number($('.instance-editor-tree').dataset.totalItems), 0, '引用弹窗也不按分组名匹配');
  type($('.modal-body input'), '概率');
  const object = store.ws.objects.find(o => o.key === store.ui.selectedObjectId);
  assert.equal(Number($('.instance-editor-tree').dataset.totalItems), effectsForObject(store.ws, object).filter((effect) =>
    `${effect.key || ''} ${effectDescription(effect)}`.includes('概率')).length);
  click($('.modal .list-item[data-effect-key]'));
  assert.equal(store.ws.objects.find((o) => o.key === store.ui.selectedObjectId).effects.filter((item) => item.effect).length, before);
  click($$('.modal-foot .btn').find((b) => b.textContent === '保存'));
  assert.equal(store.ws.objects.find((o) => o.key === store.ui.selectedObjectId).effects.filter((item) => item.effect).length, before + 1);
  assert.ok($('.preview-comment'), '词条注释应使用独立颜色');
  assert.ok($('.preview-hook'), 'hook 行应使用独立颜色');
});

await check('技能/印记可以添加自定义效果并编写事件代码', async () => {
  const obj = () => store.ws.objects.find((o) => o.key === store.ui.selectedObjectId);
  const before = obj().effects.filter((item) => item.effect === undefined).length;
  click($$('#view .card-head .btn').find((b) => b.textContent.includes('自定义效果')));
  await tick(40);
  assert.equal(obj().effects.filter((item) => item.effect === undefined).length, before);
  assert.ok($('.modal .ce-input'), '弹窗应出现代码编辑器');
  type($('.modal .ce-input'), 'self.hp += 1');
  change($('.modal .hook-select'), 'onSkillDefault');
  assert.equal($('.modal .ce-input').value, 'self.hp += 1', '切换事件保留代码草稿');
  click($$('.modal-foot .btn').find((b) => b.textContent === '保存'));
  await tick(40);
  assert.equal(obj().effects.filter((item) => item.effect === undefined).length, before + 1);
  assert.deepEqual(obj().effects.slice(-2).map((item) => item.effect === undefined ? 'block' : 'instance'), ['instance', 'block']);
  const exported = JSON.parse(store.exportJson()).skills.find((skill) => skill.key === obj().key);
  assert.deepEqual(Object.keys(exported.effects.at(-1)).sort(), ['args', 'code', 'hook']);
  assert.ok(exported.effects.at(-2).effect && Object.hasOwn(exported.effects.at(-2), 'args'));
  assert.ok(!('instances' in exported) && !('customEffects' in exported));
  assert.equal($('#view .custom-effect-card input, #view .custom-effect-card textarea, #view .custom-effect-card select'), null);
  assert.match($$('#view .preview').at(-1).textContent, /self\.hp \+= 1/);
  const edit = () => click([...$$('#view .custom-effect-card').at(-1).querySelectorAll('.btn')].find((b) => b.textContent === '编辑'));
  edit();
  type($('.modal .ce-input'), 'draft only');
  click($$('.modal-foot .btn').find((b) => b.textContent === '取消'));
  assert.equal(obj().effects.at(-1).code, 'self.hp += 1');
  edit();
  type($('.modal .ce-input'), 'self.hp += 2');
  click($$('.modal-foot .btn').find((b) => b.textContent === '保存'));
  assert.equal(obj().effects.at(-1).code, 'self.hp += 2');
  store.undo();
  assert.equal(obj().effects.at(-1).code, 'self.hp += 1');
});

/* ---------------- 导入导出 ---------------- */

console.log('导入导出：');

await check('切到导入导出页，统计与 JSON 操作都在', () => {
  click($('[data-view="io"]'));
  const stats = $$('#view .stat');
  assert.ok(stats.length >= 8, `统计卡片 ${stats.length}`);
  const btns = $$('#view .btn').map((b) => b.textContent);
  assert.ok(btns.some((t) => t.includes('下载 JSON')), btns.join(' | '));
  assert.ok(btns.some((t) => t.includes('加载 demo.json')), btns.join(' | '));
  assert.ok(!btns.some((t) => t.includes('语料')), btns.join(' | '));
});

await check('数据预览子页显示高亮 JSON 与数组逐行内容', () => {
  click($('[data-io-tab="preview"]'));
  const preview = $('#view .config-preview');
  assert.ok(preview && preview.querySelector('.json-tree, .json-node'));
  assert.ok(preview.querySelectorAll('.json-key').length > 0);
  assert.ok(preview.querySelectorAll('.json-inline').length > 0);
  click($('[data-io-tab="transfer"]'));
});

await check('数据结构分别定义 Skill、Buff、Emblem、Feature，并统一使用 tips', () => {
  click($('[data-io-tab="schema"]'));
  const schema = $('.ts-schema').textContent;
  for (const name of ['Skill', 'Buff', 'Emblem', 'Feature', 'Transform', 'Item', 'Weather', 'SystemEffect']) assert.ok(schema.includes(`interface ${name} {`), name);
  assert.match(schema, /type ParamType = [^;]*'item'[^;]*'system'/);
  assert.ok(schema.includes('items: Item[];'));
  assert.ok(schema.includes('systemEffects: SystemEffect[];'));
  assert.ok(schema.includes('type EffectItem = Instance | Block;'));
  assert.ok(!schema.includes('interface CustomEffect'));
  assert.ok(!schema.includes('EffectObject'));
  assert.equal((schema.match(/tips: string;/g) || []).length, 8);
  const featureType = schema.match(/export interface Feature \{[\s\S]*?\n\}/)?.[0] || '';
  const emblemType = schema.match(/export interface Emblem \{[\s\S]*?\n\}/)?.[0] || '';
  assert.ok(!featureType.includes('features: string;'));
  assert.ok(!emblemType.includes('description: string;'));
  click($('[data-io-tab="transfer"]'));
});

await check('Ctrl+S 能导出工程 JSON', () => {
  store.setMessage('', '');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
  assert.match(store.ui.message, /已导出工程 JSON/, store.ui.message);
});

await check('撤销 / 重做可用', () => {
  const before = store.stats().objects;
  store.update((ws) => {
    ws.objects.push({ key: 'skill:tmp', kind: 'skill', name: 'TMP', effects: [] });
  }, { label: '临时' });
  assert.equal(store.stats().objects, before + 1);
  store.undo();
  assert.equal(store.stats().objects, before);
  store.redo();
  assert.equal(store.stats().objects, before + 1);
  store.undo();
});

await check('四类定义支持上下切换、人工确认、侧栏对号和导出', () => {
  store.update((ws) => {
    ws.extendedFunctions.push(
      { id: 'test-ext-one', code: 'testExtOne', params: [], implementation: '' },
      { id: 'test-ext-two', code: 'testExtTwo', params: [], implementation: '' },
    );
  }, { label: '测试扩展函数列表' });
  for (const { tab, collection, selected } of [
    { tab: '[data-def-tab="hooks"]', collection: 'hooks', selected: 'selectedHookId' },
    { tab: '[data-def-tab="functions"]', collection: 'functions', selected: 'selectedFunctionId' },
    { tab: '[data-extension-tab="functions"]', collection: 'extendedFunctions', selected: 'selectedExtendedFunctionId' },
    { tab: '[data-extension-tab="effects"]', collection: 'skillEffects', selected: 'selectedEffectId' },
  ]) {
    click($(tab));
    const itemSelector = collection === 'skillEffects' ? '#view .list [data-effect-key]' : '#view .list .list-item';
    const visible = () => $$(itemSelector);
    const idOf = (row) => collection === 'skillEffects' ? row.dataset.effectKey : row.dataset.definitionId;
    const rows = visible();
    assert.ok(rows.length >= 2, collection);
    click(rows[0]);
    assert.equal(document.activeElement, $(`${itemSelector}.active`), collection);
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    assert.equal(store.ui[selected], idOf(rows[1]), collection);
    assert.equal(document.activeElement, $(`${itemSelector}.active`), collection);
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    assert.equal(store.ui[selected], idOf(rows[0]), collection);
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const reviewedId = store.ui[selected];
    click($('#view .card-head .review-toggle'));
    const reviewed = store.ws[collection].find((item) => (collection === 'skillEffects' ? item.key : item.id) === reviewedId);
    assert.equal(reviewed.reviewed, true, collection);
    assert.ok(visible().find((row) => idOf(row) === reviewedId)?.querySelector('.reviewed-icon'), collection);
    assert.notEqual(store.ui[selected], reviewedId, `${collection} 应跳到下一项`);
    const exported = JSON.parse(store.exportJson())[collection];
    assert.equal(exported.find((item) => item.key === (collection === 'skillEffects' ? reviewed.key : reviewed.code))?.reviewed, true, collection);
  }
});

await check('切换子页保留各自左右滚动位置和右侧选中项', () => {
  const routes = [
    { tab: '[data-def-tab="hooks"]', selected: 'selectedHookId', left: 41, right: 51 },
    { tab: '[data-def-tab="functions"]', selected: 'selectedFunctionId', left: 62, right: 72 },
    { tab: '[data-extension-tab="functions"]', selected: 'selectedExtendedFunctionId', left: 83, right: 93 },
    { tab: '[data-extension-tab="effects"]', selected: 'selectedEffectId', left: 104, right: 114 },
  ];
  for (const route of routes) {
    click($(route.tab));
    const panels = $$('#view .panel-body');
    assert.equal(panels.length, 2);
    panels[0].scrollTop = route.left;
    panels[1].scrollTop = route.right;
    route.item = store.ui[route.selected];
  }
  for (const route of routes) {
    click($(route.tab));
    const panels = $$('#view .panel-body');
    assert.equal(panels[0].scrollTop, route.left, route.tab);
    assert.equal(panels[1].scrollTop, route.right, route.tab);
    assert.equal(store.ui[route.selected], route.item, route.tab);
  }
});

await check('待确认筛选按子页保存到浏览器，刷新恢复并选中可见项', async () => {
  const { saveReviewFilter } = await import('../client/src/ui/review-filter.js');
  const routes = [
    { tab: '[data-def-tab="hooks"]', key: 'defs:hooks', collection: 'hooks', selected: 'selectedHookId' },
    { tab: '[data-def-tab="functions"]', key: 'defs:functions', collection: 'functions', selected: 'selectedFunctionId' },
    { tab: '[data-extension-tab="functions"]', key: 'defs:extendedFunctions', collection: 'extendedFunctions', selected: 'selectedExtendedFunctionId' },
    { tab: '[data-extension-tab="effects"]', key: 'effects', collection: 'skillEffects', selected: 'selectedEffectId' },
    ...['skill', 'buff', 'emblem', 'feature', 'weather'].map((kind) => ({
      tab: `[data-kind="${kind}"]`, key: `objects:${kind}`, collection: 'objects', selected: 'selectedObjectId', kind,
    })),
  ];
  for (const route of routes) saveReviewFilter(route.key, false);
  for (const route of routes) {
    click($(route.tab));
    type($('#view .search-input'), '');
    assert.equal($('#view .review-filter').getAttribute('aria-pressed'), 'false', route.key);
    click($('#view .review-filter'));
    assert.equal(localStorage.getItem(`seer2-effect-editor-review-filter:${route.key}`), '1', route.key);
    click($('[data-io-tab="transfer"]'));
    click($(route.tab));
    assert.equal($('#view .review-filter').getAttribute('aria-pressed'), 'true', route.key);
    const item = store.ws[route.collection].find((item) => (item.key === store.ui[route.selected] || item.id === store.ui[route.selected]) && (!route.kind || item.kind === route.kind));
    assert.ok(item && item.reviewed !== true, `恢复筛选后选择可见待确认项：${route.key}`);
  }
  const restored = await import('../client/src/ui/review-filter.js?reload-test');
  for (const route of routes) assert.equal(restored.loadReviewFilter(route.key), true, route.key);
  click($(routes[0].tab));
  click($('#view .review-filter'));
  assert.equal(restored.loadReviewFilter(routes[0].key), false);
  for (const route of routes.slice(1)) assert.equal(restored.loadReviewFilter(route.key), true, '各子页独立');
  for (const route of routes) saveReviewFilter(route.key, false);
});

await check('含自定义筛选按子页过滤并保存到浏览器，各子页独立', async () => {
  const { saveCustomFilter, loadCustomFilter } = await import('../client/src/ui/review-filter.js');
  const kinds = ['skill', 'buff', 'emblem', 'feature'];
  for (const kind of kinds) saveCustomFilter(`objects:${kind}`, false);
  for (const kind of kinds) {
    click($(`[data-kind="${kind}"]`));
    type($('#view .search-input'), '');
    const btn = $('#view .custom-filter');
    assert.ok(btn, `${kind} 应显示含自定义筛选按钮`);
    assert.equal(btn.getAttribute('aria-pressed'), 'false', kind);
    const expectedCount = store.ws.objects.filter((o) => o.kind === kind && (o.effects || []).some((e) => e.effect === undefined)).length;
    assert.equal(btn.querySelector('.custom-filter-count').textContent, String(expectedCount), `${kind} 含自定义计数`);

    click(btn);
    assert.equal(btn.getAttribute('aria-pressed'), 'true', kind);
    assert.equal(localStorage.getItem(`seer2-effect-editor-custom-filter:objects:${kind}`), '1', kind);
    const visibleKeys = $$('#view .list .list-item').map((el) => el.dataset.objectKey);
    assert.ok(visibleKeys.length > 0, `${kind} 开启含自定义筛选后应有可见项`);
    for (const key of visibleKeys) {
      const obj = store.ws.objects.find((o) => o.key === key);
      assert.ok((obj?.effects || []).some((e) => e.effect === undefined), `${key} 应包含自定义效果`);
    }
    const selected = store.ws.objects.find((o) => o.key === store.ui.selectedObjectId && o.kind === kind);
    assert.ok(selected && (selected.effects || []).some((e) => e.effect === undefined), `${kind} 应自动选中含自定义项`);

    click($('[data-io-tab="transfer"]'));
    click($(`[data-kind="${kind}"]`));
    assert.equal($('#view .custom-filter').getAttribute('aria-pressed'), 'true', `${kind} 切回后保留含自定义筛选`);
    assert.equal(loadCustomFilter(`objects:${kind}`), true, kind);
  }
  click($('[data-kind="skill"]'));
  click($('#view .custom-filter'));
  assert.equal(loadCustomFilter('objects:skill'), false);
  assert.equal(loadCustomFilter('objects:buff'), true, '各子页含自定义筛选独立');
  for (const kind of kinds) saveCustomFilter(`objects:${kind}`, false);
});

await check('系统效果位于精灵下方，支持独立编辑、效果、确认和路由', () => {
  const snapshot = store.exportJson();
  const previousUi = structuredClone(store.ui);
  const buttonFor = (root, text) => [...root.querySelectorAll('button')].find((btn) => btn.textContent === text);
  try {
    store.update((ws) => ws.buffEffects.push(createEffect({
      key: 'test_system_restore', name: '系统恢复X点体力',
      params: [{ key: 'X', type: 'default' }],
      blocks: [{ hook: 'onSkillDefault', code: 'self.hp += $X' }],
    })), { label: '添加系统测试用印记词条' });
    const tab = $('[data-kind="system"]');
    assert.equal(tab.previousElementSibling.dataset.kind, 'weather');
    window.location.hash = '#system-effects';
    window.dispatchEvent(new window.Event('hashchange'));
    assert.equal(store.ui.objectKindFilter, 'system');
    assert.equal($('#view .panel-head h2').textContent, '系统效果');
    assert.match($('#view').textContent, /系统效果配置/);
    click(buttonFor($('#view'), '+ 新建'));
    const key = store.ui.selectedObjectId;
    assert.match(key, /^system:\d+$/);
    click(buttonFor($('#view .card'), '编辑'));
    assert.match($('.modal-head').textContent, /编辑系统效果/);
    type($('.modal input'), '系统测试');
    click(buttonFor($('.modal-foot'), '保存'));
    assert.equal($('#view .card h3').textContent, '系统测试');

    click(buttonFor($('#view'), '+ 引用词条'));
    type($('.modal input'), 'test_system_restore');
    click($('.modal [data-effect-key="test_system_restore"]'));
    type($('.instance-editor-form input'), '5');
    click(buttonFor($('.modal-foot'), '保存'));
    assert.ok($('#view .instance-card'));
    click(buttonFor($('#view'), '+ 自定义效果'));
    type($('.modal .ce-input'), 'self.hp += 2');
    click(buttonFor($('.modal-foot'), '保存'));
    assert.equal(store.ws.objects.find((item) => item.key === key).effects.length, 2);
    assert.match($$('#view .preview').at(-1).textContent, /self.hp \+= 2/);
    click($('#view .review-toggle'));
    assert.equal(JSON.parse(store.exportJson()).systemEffects.find(item => item.key === key).reviewed, true);
    type($('#view .search-input'), key);
    assert.ok($('#view .list-item .reviewed-icon'));
    type($('#view .search-input'), '');
    store.setUi({ selectedObjectId: key });

    click($('[data-static-kind="monsters"]'));
    click(tab);
    assert.equal(store.ui.selectedObjectId, key);
    assert.equal(window.location.hash, '#system-effects');
    assert.equal($('#view .card h3').textContent, '系统测试');
  } finally {
    $('.modal-close')?.click();
    store.importJson(snapshot);
    store.setUi(previousUi);
  }
});

await check('静态配置独立分组支持表单编辑保存及独立导入导出', () => {
  click($('[data-static-kind="monsters"]'));
  assert.equal(window.location.hash, '#static-monsters');
  assert.equal($('#view .panel-head h2').textContent, '精灵形态');
  assert.ok($$('#view .list-item').length > 0);
  // 选中 3 号迪兰特：校验进化自 select 仅含序号小于 3 的精灵，且技能列表为只读表格并支持增删
  const m3Row = $$('#view .list-item').find((el) => el.dataset.staticKey === '3');
  assert.ok(m3Row);
  click(m3Row);
  const evolveField = $$('#view .field').find((f) => f.querySelector('label')?.textContent.includes('进化自'));
  assert.ok(evolveField, '精灵表单应包含进化自字段');
  const evolveSelect = evolveField.querySelector('select');
  assert.equal(evolveSelect.value, '2', '迪兰特进化自应为 2（迪迪兰）');
  const evolveIds = [...evolveSelect.options].map((o) => Number(o.value));
  assert.deepEqual(evolveIds, [0, 1, 2], '进化自仅允许选择序号小于自身的精灵');
  assert.ok($$('#view .static-skill-table thead th').map((th) => th.textContent).slice(0, 6).join(',') === '技能 ID,名称,类别,属性,威力,怒气');
  const beforeRows = $$('#view .static-skill-table tbody tr').length;
  assert.ok(beforeRows > 0);
  click([...document.querySelectorAll('#view .static-skill-add-row button')].find((b) => b.textContent === '+ 添加技能'));
  assert.equal($$('#view .static-skill-table tbody tr').length, beforeRows + 1);
  click($$('#view .static-skill-table tbody tr').at(-1).querySelector('button'));
  assert.equal($$('#view .static-skill-table tbody tr').length, beforeRows);
  click($('[data-static-kind="skills"]'));
  assert.equal(window.location.hash, '#static-skills');
  assert.equal($('#view .panel-head h2').textContent, '技能数值');
  const search = $('#view .search-input');
  search.focus();
  for (const text of ['1', '11', '11245']) {
    search.value = text;
    search.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.equal(document.activeElement, search);
  }
  assert.equal($$('#view .list-item').length, 1);
  assert.ok($('#view .list-item').textContent.includes('黑刺连击'));
  click($('[data-static-kind="buffs"]'));
  assert.equal(window.location.hash, '#static-buffs');
  const buffSelects = [...document.querySelectorAll('#view .grid-2 select')];
  const polSelect = buffSelects.find((s) => [...s.options].some((o) => o.textContent.includes('增益')));
  const dispSelect = buffSelects.find((s) => [...s.options].some((o) => o.textContent.includes('可驱散')));
  const copySelect = buffSelects.find((s) => [...s.options].some((o) => o.textContent.includes('可复制')));
  assert.ok(polSelect && dispSelect && copySelect, '印记表单应包含性质/可驱散/可复制下拉框');
  assert.equal(polSelect.options[0].textContent, '系统默认');
  assert.equal(polSelect.value, '');
  assert.equal(dispSelect.value, '');
  assert.equal(copySelect.value, '');
  polSelect.value = '1';
  polSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
  click([...document.querySelectorAll('#view button')].find((b) => b.textContent === '保存'));
  assert.equal(JSON.parse(window.localStorage.getItem('seer2-static-config-v1')).buffs[0].polarity, 1);
  assert.ok($('#view .list-item').textContent.includes('增益'));
  const polSelectAfter = [...document.querySelectorAll('#view .grid-2 select')].find((s) => [...s.options].some((o) => o.textContent.includes('增益')));
  polSelectAfter.value = '';
  polSelectAfter.dispatchEvent(new window.Event('change', { bubbles: true }));
  click([...document.querySelectorAll('#view button')].find((b) => b.textContent === '保存'));
  assert.equal('polarity' in JSON.parse(window.localStorage.getItem('seer2-static-config-v1')).buffs[0], false, '改回系统默认后应移除显式 polarity 覆盖');
  click($('[data-static-kind="typeRates"]'));
  assert.equal(window.location.hash, '#static-type-rates');
  const addBtn = [...document.querySelectorAll('#view button')].find((b) => b.textContent === '+ 新建');
  click(addBtn);
  const saveBtn = [...document.querySelectorAll('#view button')].find((b) => b.textContent === '保存');
  click(saveBtn);
  click($('[data-io-tab="static-schema"]'));
  assert.equal(window.location.hash, '#static-schema');
  assert.ok($('.ts-schema').textContent.includes('interface StaticConfigFile'));
  click($('[data-io-tab="static-transfer"]'));
  assert.equal(window.location.hash, '#static-transfer');
  assert.ok($('#view').textContent.includes('static-config.json'));
});

await tick(50);
console.log(`\n通过 ${passed} 项检查${failures.length ? `，失败 ${failures.length} 项：${failures.join('、')}` : '，全部通过 ✅'}`);
if (failures.length) process.exitCode = 1;

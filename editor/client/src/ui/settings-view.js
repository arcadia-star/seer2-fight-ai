import { DEFAULT_PROMPT, loadAiSettings, saveAiSettings } from '../ai-settings.js';
import { buildAiPrompt, detectAiModels, requestAi } from '../ai.js';
import { h, field, button, textInput, selectInput } from './dom.js';

export function mount(container, ctx) {
  const { store } = ctx;
  const draft = loadAiSettings();
  const status = h('div', { class: 'hint', role: 'status', hidden: true });
  const modelSelect = h('select', { class: 'select', hidden: true, onchange: (event) => {
    if (event.target.value) {
      draft.model = event.target.value;
      modelInput.value = draft.model;
    }
  } });
  const modelStatus = h('div', { class: 'hint', role: 'status', hidden: true });
  const modelInput = textInput(draft.model, (value) => {
    draft.model = value;
    if (modelSelect.value !== value) modelSelect.value = '';
  });
  const detectButton = button('自动检测', async () => {
    detectButton.disabled = true;
    modelStatus.hidden = false;
    modelStatus.className = 'hint';
    modelStatus.textContent = '正在读取可用模型…';
    modelSelect.hidden = true;
    try {
      const models = await detectAiModels(draft);
      modelSelect.replaceChildren(
        h('option', { value: '', text: `选择模型（共 ${models.length} 个）` }),
        ...models.map((id) => h('option', { value: id, text: id })),
      );
      modelSelect.value = models.includes(draft.model) ? draft.model : '';
      modelSelect.hidden = false;
      modelStatus.textContent = `检测到 ${models.length} 个模型，请从下拉列表选择。`;
    } catch (error) {
      modelStatus.className = 'hint text-error';
      modelStatus.textContent = `${error.message}；仍可手动填写模型名。`;
    } finally {
      detectButton.disabled = false;
    }
  }, { size: 'sm' });
  const keyInput = h('input', {
    class: 'input', type: 'password', value: draft.key, autocomplete: 'off',
    oninput: (event) => { draft.key = event.target.value; },
  });
  const templateInput = h('textarea', {
    class: 'textarea settings-prompt', value: draft.promptTemplate,
    oninput: (event) => { draft.promptTemplate = event.target.value; },
  });
  const preview = h('pre', { class: 'preview settings-preview' });
  const sampleObject = () => store.ws.objects.find((object) => object.key === store.ui.selectedObjectId) || store.ws.objects[0];
  const renderPreview = () => {
    const object = sampleObject();
    preview.textContent = object ? buildAiPrompt(draft, store.ws, object) : '暂无可预览的效果应用对象';
  };
  const setStatus = (message, error = false) => {
    status.hidden = false;
    status.textContent = message;
    status.className = `hint${error ? ' text-error' : ''}`;
  };
  const testButton = button('测试连接', async () => {
    testButton.disabled = true;
    setStatus('正在测试连接…');
    try {
      const answer = await requestAi(draft, '仅回复 OK。');
      setStatus(`连接成功：${answer.slice(0, 120)}`);
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      testButton.disabled = false;
    }
  });
  const resetButton = button('恢复默认模板', () => {
    draft.promptTemplate = DEFAULT_PROMPT;
    templateInput.value = DEFAULT_PROMPT;
    renderPreview();
  }, { size: 'sm' });

  container.append(h('div', { class: 'settings-page' }, [
    h('div', { class: 'panel' }, [
      h('div', { class: 'panel-head' }, [h('h2', { text: '网页设置（本地）' })]),
      h('div', { class: 'panel-body stack' }, [
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: 'AI 接口' })]),
          h('div', { class: 'card-body settings-interface-body' }, [
            field('Base URL', textInput(draft.url, (value) => { draft.url = value; }, { placeholder: 'https://api.openai.com/v1' }), '填写接口基础地址；也兼容以 /chat/completions、/responses 结尾的完整地址。'),
            field('API Key', h('div', { class: 'row' }, [
              keyInput,
              button('显示', (event) => {
                const visible = keyInput.type === 'password';
                keyInput.type = visible ? 'text' : 'password';
                event.target.textContent = visible ? '隐藏' : '显示';
              }, { size: 'sm' }),
            ]), 'Key 只保存在当前浏览器的 localStorage，不进入项目配置或导出文件。'),
            h('div', { class: 'field-grid' }, [
              field('模型名', h('div', { class: 'settings-model-control' }, [
                h('div', { class: 'row settings-model-row' }, [modelInput, detectButton]),
                modelSelect,
                modelStatus,
              ])),
              field('接口格式', selectInput(draft.mode, [
                { value: 'auto', label: '自动判断' },
                { value: 'chat', label: 'Chat Completions' },
                { value: 'responses', label: 'Responses' },
              ], (value) => { draft.mode = value; })),
            ]),
            h('div', { class: 'settings-section-label', text: '生成选项' }),
            h('div', { class: 'field-grid' }, [
              field('流式输出', h('label', { class: 'checkbox-row settings-stream-control' }, [
                h('input', { type: 'checkbox', checked: draft.stream, onchange: (event) => { draft.stream = event.target.checked; } }),
                '启用 stream',
              ]), '开启后可实时查看生成内容。'),
              field('推理摘要', selectInput(draft.reasoningSummary, [
                { value: '', label: '不请求' },
                { value: 'auto', label: '自动' },
                { value: 'concise', label: '简短' },
                { value: 'detailed', label: '详细' },
              ], (value) => { draft.reasoningSummary = value; }), '仅用于 Responses，是否返回由模型和接口决定。'),
            ]),
            h('div', { class: 'settings-actions' }, [
              button('保存设置', () => {
                try {
                  saveAiSettings(draft);
                  setStatus('已保存到当前浏览器');
                } catch (error) { setStatus(`保存失败：${error.message}`, true); }
              }, { variant: 'primary' }),
              testButton,
              status,
            ]),
          ]),
        ]),
        h('div', { class: 'card' }, [
          h('div', { class: 'card-head' }, [h('h3', { text: '提示词模板' }), h('span', { class: 'grow' }), resetButton]),
          h('div', { class: 'card-body stack' }, [
            h('div', { class: 'hint', text: '可用变量：{{object}}、{{existingEffects}}、{{effectsCatalog}}、{{hooks}}、{{functions}}、{{variables}}、{{objectCatalog}}。输出 JSON 的格式要求会自动附加。' }),
            templateInput,
            h('details', {}, [
              h('summary', { text: '预览最终提示词' }),
              h('div', { class: 'settings-preview-toolbar' }, [button('刷新预览', renderPreview, { size: 'sm' })]),
              preview,
            ]),
          ]),
        ]),
      ]),
    ]),
  ]));
  renderPreview();
}

export function unmount() {}

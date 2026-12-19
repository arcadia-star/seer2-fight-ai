import { buildAiPrompt, parseAiSuggestions, requestAi } from '../ai.js';
import { loadAiSettings } from '../ai-settings.js';
import { h, button } from './dom.js';
import { openModal } from './modal.js';

export function openAiCompletion(store, objectKey) {
  const object = store.ws.objects.find((item) => item.key === objectKey);
  if (!object) return;
  const settings = loadAiSettings();
  const controller = new AbortController();
  const modal = openModal({ title: `AI 补全：${object.name || object.key}`, width: 980, onClose: () => controller.abort() });
  const body = h('div', { class: 'stack' });
  const status = h('div', { class: 'hint', role: 'status' });
  const streamedText = h('pre', { class: 'preview', text: '' });
  const progressDetails = h('details', { hidden: true, open: true }, [
    h('summary', { text: '生成内容' }), streamedText,
  ]);
  const reasoningText = h('pre', { class: 'preview', text: '' });
  const reasoningDetails = h('details', { hidden: true, open: true }, [
    h('summary', { text: '思考摘要' }), reasoningText,
  ]);
  const suggestionsBox = h('div', { class: 'stack' });
  const applyButton = button('添加所选建议', () => {}, { variant: 'primary', disabled: true });
  const retryButton = button('重新生成', () => generate());
  modal.body.append(body);
  modal.foot.append(button('取消', () => modal.close()), retryButton, applyButton);

  if (!settings.url || !settings.key || !settings.model) {
    body.append(h('div', { class: 'empty', text: '请先在「网页设置（本地）」中填写 Base URL、Key 和模型名。' }));
    retryButton.disabled = true;
    modal.foot.insertBefore(button('打开设置', () => {
      modal.close();
      store.setUi({ view: 'settings' });
    }), retryButton);
    return;
  }

  body.append(status, reasoningDetails, progressDetails, suggestionsBox);

  async function generate() {
    retryButton.disabled = true;
    applyButton.disabled = true;
    suggestionsBox.replaceChildren();
    streamedText.textContent = '';
    reasoningText.textContent = '';
    progressDetails.hidden = true;
    progressDetails.open = true;
    reasoningDetails.hidden = true;
    status.textContent = '正在生成建议…';
    status.className = 'hint';
    try {
      const prompt = buildAiPrompt(settings, store.ws, object);
      const reply = await requestAi(settings, prompt, controller.signal, ({ text, reasoning }) => {
        if (controller.signal.aborted) return;
        if (text) {
          progressDetails.hidden = false;
          streamedText.textContent = text;
          status.textContent = `正在生成建议…已收到 ${text.length} 字`;
        }
        if (reasoning) {
          reasoningDetails.hidden = false;
          reasoningText.textContent = reasoning;
        }
      });
      if (controller.signal.aborted) return;
      progressDetails.open = false;
      const suggestions = parseAiSuggestions(reply, store.ws, object);
      if (!suggestions.length) {
        status.textContent = 'AI 没有建议新增效果。';
        return;
      }
      const validCount = suggestions.filter((item) => item.valid).length;
      status.textContent = `返回 ${suggestions.length} 条建议，其中 ${validCount} 条通过校验。请勾选需要添加的项。`;
      const boxes = [];
      for (const [index, suggestion] of suggestions.entries()) {
        const checkbox = h('input', { type: 'checkbox', checked: suggestion.valid, disabled: !suggestion.valid });
        boxes.push(checkbox);
        checkbox.addEventListener('change', () => {
          applyButton.disabled = !boxes.some((box, i) => box.checked && suggestions[i].valid);
        });
        suggestionsBox.append(h('div', { class: 'card ai-suggestion' }, [
          h('div', { class: 'card-head' }, [
            checkbox,
            h('strong', { text: `${index + 1}. ${suggestion.title}` }),
            h('span', { class: 'grow' }),
            suggestion.valid ? h('span', { class: 'badge', text: '可添加' }) : h('span', { class: 'badge badge-warn', text: '需检查' }),
          ]),
          h('div', { class: 'card-body stack' }, [
            suggestion.reason ? h('div', { class: 'hint', text: suggestion.reason }) : null,
            h('pre', { class: 'preview', text: suggestion.preview || '' }),
            ...suggestion.problems.map((problem) => h('div', { class: 'hint text-error', text: problem.message })),
          ]),
        ]));
      }
      applyButton.disabled = !boxes.some((box) => box.checked);
      applyButton.onclick = () => {
        const selected = suggestions.filter((item, index) => boxes[index].checked && item.valid).map((item) => structuredClone(item.value));
        if (!selected.length) return;
        store.update((ws) => {
          const target = ws.objects.find((item) => item.key === objectKey);
          if (!target) return;
          target.effects.push(...selected);
          delete target.reviewed;
        }, { label: `AI 补全 ${object.name || object.key}` });
        modal.close();
      };
    } catch (error) {
      if (controller.signal.aborted) return;
      status.textContent = `生成失败：${error.message}`;
      status.className = 'hint text-error';
    } finally {
      retryButton.disabled = false;
    }
  }

  generate();
}

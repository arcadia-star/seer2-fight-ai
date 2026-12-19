import { isEnumType, paramOptions, optionLabel } from '../model.js';
import { textInput, integerInput, selectInput, searchableSelect } from './dom.js';

/** 按参数类型选择数值或枚举输入框。 */
export function paramInput(ws, param, value, onChange, { signed = false, optional = false } = {}) {
  const options = paramOptions(ws, param).map(option => ({ value: option.key, label: optionLabel(option) }));
  if (optional) options.unshift({ value: '', label: '（未填）' });
  if (isEnumType(param.type) && options.length) {
    return param.type === 'enum' ? selectInput(value, options, onChange)
      : searchableSelect(value, options, onChange, { placeholder: '搜索枚举值或名称…' });
  }
  return param.type === 'default' ? integerInput(value, onChange, { signed, placeholder: param.defaultValue || '' })
    : textInput(value, onChange);
}

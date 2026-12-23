/** 精灵系别沿用 PetConfig XML 的 Type 数值；petType: 前缀只是枚举标记。 */
export const PET_TYPES = Object.freeze([
  ['1', '普通'], ['2', '草'], ['3', '水'], ['4', '火'], ['5', '风'],
  ['6', '虫'], ['7', '飞行'], ['8', '电'], ['9', '地面'], ['10', '冰'],
  ['11', '超能'], ['12', '光'], ['13', '暗影'], ['14', '战斗'], ['15', '龙'],
  ['16', '沙漠'], ['17', '神秘'], ['18', '特质'], ['19', '精灵王'],
  ['20', '上古'], ['21', '圣灵'], ['22', '神迹'], ['23', '神盾'],
].map(([id, name]) => Object.freeze({ key: `petType:${id}`, name })));

/** Pet.sex 使用数值：petSex:1 为雌性、petSex:2 为雄性；前缀只是枚举标记。XML 的 Gender 字段是比例。 */
export const PET_GENDERS = Object.freeze([
  Object.freeze({ key: 'petSex:1', name: '雌性' }),
  Object.freeze({ key: 'petSex:2', name: '雄性' }),
]);

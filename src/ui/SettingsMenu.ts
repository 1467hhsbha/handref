import { DETAIL_RANGE } from '../garment/garments';
import { languages, LOCALES, tr } from '../i18n';
import { alterGarment, BACKGROUNDS, type AppState, type Store } from '../state';
import { button, h, row, segmented, slider, swatches } from './controls';

/**
 * 右上角的设置：与正在画什么无关、调一次就不常动的选项。
 * 用浏览器自带的浮层，点外面或按 Esc 关闭；不遮画面，改背景、精度时能直接看到效果
 */
export function settingsMenu(store: Store<AppState>): HTMLElement[] {
  const locales = segmented(
    store,
    LOCALES.map((locale) => ({ value: locale, label: languages[locale].name })),
    { get: (s) => s.locale, set: (s, locale) => (s.locale = locale) },
  );
  LOCALES.forEach((locale, i) => locales.children[i].setAttribute('lang', languages[locale].tag));
  // 与软硬一样按倍数的对数调节，最右边（默认）是版型原本的疏密
  const detail = slider(
    store,
    tr((m) => m.settings.detail),
    {
      min: Math.log2(DETAIL_RANGE.min),
      max: Math.log2(DETAIL_RANGE.max),
      step: 0.25,
      format: (v) => `×${(2 ** v).toFixed(2)}`,
      ends: [tr((m) => m.settings.coarse), tr((m) => m.settings.fine)],
      help: tr((m) => m.settings.detailHelp),
    },
    { get: (s) => Math.log2(s.garment.detail), set: (s, v) => alterGarment(s, (garment) => (garment.detail = 2 ** v)) },
  );
  const menu = h('div', { id: 'settings', class: 'settings section-body', popover: 'manual' },
    row(store, tr((m) => m.settings.language), locales),
    row(store, tr((m) => m.settings.background), swatches(store, BACKGROUNDS, { get: (s) => s.view.background, set: (s, v) => (s.view.background = v) })),
    detail,
  );
  // 显式控制开关：声明式 popovertarget 的 toggle 会与 light-dismiss 叠加，在部分 WebView 里点了「关闭」却又立即打开。
  const open = button(store, { icon: 'settings', label: tr((m) => m.settings.title) }, () => {
    if (menu.matches(':popover-open')) menu.hidePopover();
    else menu.showPopover();
  }, 'tool');
  // manual 模式下浏览器不自动收起：点浮层外面或按 Esc 关闭。
  document.addEventListener('pointerdown', (event) => {
    if (!menu.matches(':popover-open')) return;
    if (menu.contains(event.target as Node) || open.contains(event.target as Node)) return;
    menu.hidePopover();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menu.matches(':popover-open')) menu.hidePopover();
  });
  return [open, menu];
}

import type { ArchiveAction } from '../garment/clothArchive';
import { MESSAGES, tr } from '../i18n';
import { SUBJECTS, setFineTuning, type Subject, shownCategory, type AppState, type Store } from '../state';
import { button, h, select, showWhen, toggleButton, watch } from './controls';
import { settingsMenu } from './SettingsMenu';

/** 场景和设置常驻页头，独立于可更换背景、缩放的画布。 */
export function mountTopBar(store: Store<AppState>, header: HTMLElement, choose: (subject: Subject) => void): void {
  const subjects = select(
    store,
    SUBJECTS.map((value) => ({ value, label: tr((m) => m.subjects[value]) })),
    store.get().subject,
    choose,
  );
  watch(store, ({ locale }) => subjects.setAttribute('aria-label', MESSAGES[locale].app.subject));
  header.append(subjects, ...settingsMenu(store));
}

export function clothTools(store: Store<AppState>, run: (action: ArchiveAction) => void): HTMLElement {
  const pull = toggleButton(store, { icon: 'palm', label: tr((m) => m.garment.pull) }, {
    get: (s) => s.garment.pulling,
    set: (s, on) => {
      if (on) {
        setFineTuning(s, false);
        s.garment.held = false;
      }
      s.garment.pulling = on;
    },
  }, 'pull-cloth');
  const save = button(store, { icon: 'save', label: tr((m) => m.garment.save) }, () => run('save'));
  const load = button(store, { icon: 'load', label: tr((m) => m.garment.load) }, () => run('load'));
  const message = h('span', { class: 'cloth-status', role: 'status' });
  let timer: number;
  store.subscribe(({ garment, locale }, prev) => {
    if (garment.archive === prev.garment.archive && locale === prev.locale) return;
    window.clearTimeout(timer);
    message.textContent = garment.archive ? MESSAGES[locale].garment.archive[garment.archive] : '';
    if (garment.archive) timer = window.setTimeout(() => store.update((s) => { s.garment.archive = null; }), 2000);
  });
  const tools = h('div', { class: 'cloth-tools' }, pull, save, load, message);
  return showWhen(store, tools, (s) => shownCategory(s) !== null && !s.garment.failure);
}

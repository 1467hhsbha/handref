import { h } from '../src/ui/controls';

const COUNTED = 'handref.launch.counted';

// The apps run from bundled files, so the site's Cloudflare Web Analytics never sees them.
// Each launch opens this empty page, where Cloudflare adds its script. The page's visits are
// the launches, and their operating system tells the apps apart. Offline launches go uncounted.
export function countLaunch(): void {
  // Returning from the About page loads the viewer again within the same launch.
  if (sessionStorage.getItem(COUNTED)) return;
  sessionStorage.setItem(COUNTED, '1');
  document.body.append(h('iframe', {
    src: 'https://handref.top/app/', hidden: '', referrerpolicy: 'no-referrer',
    // The script needs the page's own origin to report. Everything else stays blocked, including leaving the viewer.
    sandbox: 'allow-scripts allow-same-origin',
  }));
}

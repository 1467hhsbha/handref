declare global {
  interface Window {
    /** Set by the desktop and Android apps from Cargo's package version. Absent on the website. */
    handrefVersion?: string;
    /** Set by the Android app, whose WebView can't download blobs. */
    handrefFiles?: { save(name: string, type: string, base64: string): void };
  }
}

export const repository = 'moayuisuda/handref';
export const releases = 'https://github.com/' + repository + '/releases';

/** The APK of a release through the Xget proxy, because GitHub downloads are slow in mainland China. */
export const apk = (version: string) => `https://xget-5sd.pages.dev/gh/${repository}/releases/download/v${version}/HandRef-android.apk`;

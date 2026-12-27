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

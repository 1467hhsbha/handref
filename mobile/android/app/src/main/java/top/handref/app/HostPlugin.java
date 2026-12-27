package top.handref.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Set;

/** What the site needs from the app. Plugins load before the first page, so every page sees it from the start. */
@CapacitorPlugin
public class HostPlugin extends Plugin {

    @Override
    public void load() {
        Bridge bridge = getBridge();
        WebView view = bridge.getWebView();
        // The same global the desktop app sets. The site shows it on the About page and checks for updates.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, "window.handrefVersion = '" + BuildConfig.VERSION_NAME + "';", Set.of(bridge.getLocalUrl()));
        }
        view.addJavascriptInterface(new Files(), "handrefFiles");
        bridge.setWebViewClient(new SiteClient(bridge));
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (view.canGoBack()) view.goBack();
                else getActivity().moveTaskToBack(true);
            }
        });
    }

    /** WebView ignores downloads of blob URLs, so the page hands the bytes over instead. */
    private class Files {

        @JavascriptInterface
        public void save(String name, String type, String base64) {
            boolean image = type.startsWith("image/");
            String folder = image ? Environment.DIRECTORY_PICTURES : Environment.DIRECTORY_DOWNLOADS;
            ContentValues entry = new ContentValues();
            entry.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            entry.put(MediaStore.MediaColumns.MIME_TYPE, type);
            entry.put(MediaStore.MediaColumns.RELATIVE_PATH, folder + "/HandRef");
            ContentResolver files = getContext().getContentResolver();
            Uri file = files.insert(image ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI : MediaStore.Downloads.EXTERNAL_CONTENT_URI, entry);
            try (OutputStream out = files.openOutputStream(file)) {
                out.write(Base64.decode(base64, Base64.DEFAULT));
                toast(getContext().getString(R.string.saved, folder));
            } catch (IOException error) {
                Logger.error("Unable to save " + name, error);
                files.delete(file, null, null);
                toast(getContext().getString(R.string.save_failed));
            }
        }

        private void toast(String message) {
            getActivity().runOnUiThread(() -> Toast.makeText(getContext(), message, Toast.LENGTH_SHORT).show());
        }
    }

    /** Capacitor answers every path without an extension with the home page. The About pages are directories of their own. */
    private static class SiteClient extends BridgeWebViewClient {

        SiteClient(Bridge bridge) {
            super(bridge);
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            String path = url.getPath();
            boolean directory = path != null && path.length() > 1 && path.endsWith("/");
            return super.shouldInterceptRequest(view, directory ? new FileRequest(request, url.buildUpon().path(path + "index.html").build()) : request);
        }
    }
}

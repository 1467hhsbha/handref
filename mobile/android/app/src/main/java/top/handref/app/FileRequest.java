package top.handref.app;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import java.util.Map;

/** The same request for another file. The page keeps the address it was opened with. */
record FileRequest(WebResourceRequest request, Uri url) implements WebResourceRequest {

    @Override
    public Uri getUrl() {
        return url;
    }

    @Override
    public boolean isForMainFrame() {
        return request.isForMainFrame();
    }

    @Override
    public boolean isRedirect() {
        return request.isRedirect();
    }

    @Override
    public boolean hasGesture() {
        return request.hasGesture();
    }

    @Override
    public String getMethod() {
        return request.getMethod();
    }

    @Override
    public Map<String, String> getRequestHeaders() {
        return request.getRequestHeaders();
    }
}

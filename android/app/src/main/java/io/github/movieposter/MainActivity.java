package io.github.movieposter;

import android.app.Activity;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

/** Shows the poster page full screen and keeps the TV awake. */
public class MainActivity extends Activity {
    private static final String URL = "https://tooning.co/tv/";
    private WebView web;
    private VideoLayer video;
    private final Runnable retry = () -> web.loadUrl(URL);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // Trailers start by themselves, with sound: nobody is there to press play.
        settings.setMediaPlaybackRequiresUserGesture(false);
        web.setBackgroundColor(0xff000000);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                video.release(); // the page reloads itself after a deploy
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                // No network yet (common right after boot): try again shortly.
                if (request.isForMainFrame()) {
                    view.removeCallbacks(retry);
                    view.postDelayed(retry, 10000);
                }
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                recreate();
                return true;
            }
        });
        FrameLayout root = new FrameLayout(this);
        root.addView(web);
        setContentView(root);
        video = new VideoLayer(root);
        web.addJavascriptInterface(video, "TvPlayer");
        web.loadUrl(URL);
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    // Home button: tells the page it is hidden, so a trailer doesn't keep playing.
    @Override
    protected void onPause() {
        video.setPaused(true);
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        video.setPaused(false);
    }

    @Override
    protected void onDestroy() {
        web.removeCallbacks(retry);
        video.release();
        web.destroy();
        super.onDestroy();
    }
}

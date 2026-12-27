package top.handref.app;

import android.os.Bundle;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle state) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(HostPlugin.class);
        super.onCreate(state);
    }
}

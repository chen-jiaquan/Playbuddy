package com.tuoda

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.tuoda.spi.AndroidClipboardPort
import com.tuoda.ui.TuodaApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            TuodaApp(clipboard = AndroidClipboardPort(applicationContext), communityEnabled = false)
        }
    }
}

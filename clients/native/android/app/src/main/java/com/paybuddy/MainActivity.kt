package com.paybuddy

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.paybuddy.spi.AndroidClipboardPort
import com.paybuddy.ui.PayBuddyApp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PayBuddyApp(clipboard = AndroidClipboardPort(applicationContext), communityEnabled = false)
        }
    }
}

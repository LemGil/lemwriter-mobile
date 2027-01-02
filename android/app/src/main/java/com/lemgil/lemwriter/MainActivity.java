package com.lemgil.lemwriter;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin local de grabación (etapa 2): registrar antes de
        // super.onCreate para que el puente lo cargue al crearse.
        registerPlugin(GrabadorExtendidoPlugin.class);
        super.onCreate(savedInstanceState);
    }
}

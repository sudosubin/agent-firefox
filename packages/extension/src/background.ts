import "@extension/runtime/events";
import "@extension/runtime/requests";
import "@extension/runtime/ui";
ready.then(() => startNative(dispatch)).catch(logError);

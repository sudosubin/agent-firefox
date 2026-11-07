import "@extension/runtime/events";
import "@extension/runtime/requests";
import "@extension/runtime/ui";
import {ready} from "@extension/runtime/boot";
import {startNative} from "@extension/runtime/native";
ready.then(() => startNative(dispatch)).catch(logError);

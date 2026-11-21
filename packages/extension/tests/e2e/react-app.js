// Real React 19 app for the react commands (bundled by the fixture on demand).
import {Suspense, createElement as h, lazy, memo, useState} from "react";
import {createRoot} from "react-dom/client";

const Item = memo(function Item({label}) {
  return h("li", null, label);
});
function Counter({start}) {
  const [count, setCount] = useState(start);
  return h("button", {id: "react-count", onClick: () => setCount(count + 1)}, "Count " + count);
}
const Never = lazy(() => new Promise(() => {}));
function App() {
  return h(
    "main",
    null,
    h("ul", null, h(Item, {key: "a", label: "alpha"}), h(Item, {key: "b", label: "beta"})),
    h(Counter, {start: 3}),
    h(Suspense, {fallback: h("p", {id: "fallback"}, "Loading")}, h(Never)),
  );
}
createRoot(document.getElementById("root")).render(h(App));

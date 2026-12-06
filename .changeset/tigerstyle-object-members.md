---
'uphill': patch
---

Stopped the TigerStyle pack's recursion check from reading an object property's call to the outer binding of the same name, such as `{ dispose: () => dispose(client) }`, as a self-call.

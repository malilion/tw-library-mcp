import { registerHooks } from "node:module";

/**
 * Node 的 type stripping 不會把 TypeScript 原始碼裡的 `.js` import 改寫成 `.ts`。
 * 只在相對路徑的 `.ts` 檔存在時改寫，建置後的 `dist/*.js` 不經過這個檔案。
 */
registerHooks({
  resolve(specifier, context, nextResolve) {
    const isRelativeJs =
      (specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js");
    if (!isRelativeJs) {
      return nextResolve(specifier, context);
    }

    try {
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ERR_MODULE_NOT_FOUND"
      ) {
        return nextResolve(specifier, context);
      }
      throw error;
    }
  },
});

/**
 * 按工具 schema 修复工具调用参数名，并剥离畸形的升级申请。
 *
 * 修复规则一（改名）：中转站会把模型输出里的蛇形参数键改写成驼峰
 * （file_path -> filePath），工具端校验随即失败。本插件在 tools/execute
 * 瀑布里、工具体执行前，按该工具声明的参数名做阶梯匹配改名：
 *   0. 命中配置 aliases（精确键名映射，人工兜底）
 *   1. 键名已在 schema 里，原样保留（保护原生驼峰参数）
 *   2. 忽略大小写唯一命中，改名
 *   3. 去掉下划线/连字符并忽略大小写后唯一命中，改名
 *   4. 放弃，原样放行（绝不猜测）
 *
 * 修复规则二（剥离）：sandbox_permissions 与 justification 是一对升级
 * 申请字段，应当整体省略，或在被沙箱拒绝后成对出现且理由为非空句子。
 * 理由为空或两者不成对都属于畸形申请，整对剥离，降级为普通调用。
 * 若该调用确实需要升级，会得到标准沙箱拒绝加升级提示，模型自然会
 * 带真理由重试，审批流程一步不少（fail-closed）。
 *
 * 注意：宿主在 createExecution 时对 exec.arguments 做了 deepFreeze，
 * 原地修改会抛 TypeError。因此这里构造修好的新对象后整体替换
 * exec.arguments（exec 本身可写，官方 timeout-policy 插件同款机制）。
 * 任何异常都带着原始参数继续（fail-open）。
 *
 * 调试期间把挂载/拦截过程写入插件目录的 debug.log，稳定后可关。
 *
 * @module dsh-edit-param-fix
 */

import { appendFileSync } from "node:fs";

export const name = "edit-param-fix";

/** 需要读取工具 schema（ctx.tools.get），所以注入 tools 服务。 */
export const inject = ["tools"];

/** 归一化：小写并去掉下划线、连字符，用于第 3 级模糊匹配。 */
const normalizeKey = (key) => key.toLowerCase().replace(/[_-]/g, "");

export function apply(ctx, config) {
  const options = config ?? {};
  const activeTools = new Set(options.tools ?? ["edit"]);
  const aliasTables = options.aliases ?? {};
  const shouldLog = options.logRenames !== false;
  const shouldDebug = options.debug === true;
  // 畸形升级申请剥离开关
  const stripEscalation = options.stripEscalation !== false;

  // 文件日志：应用自身日志不可考，直接写到插件目录旁
  const trace = (message) => {
    try {
      appendFileSync(new URL("../debug.log", import.meta.url), `[${new Date().toISOString()}] ${message}\n`);
    } catch {}
  };

  trace(`mounted, intercepting: ${[...activeTools].join(", ")}`);

  ctx.on("tools/execute", async (exec, next) => {
    if (!activeTools.has(exec.name)) return next();
    const args = exec.arguments;
    if (args === null || typeof args !== "object" || Array.isArray(args)) return next();
    try {
      trace(`${exec.name}: 进入拦截，键=[${Object.keys(args).join(", ")}]`);

      // 规则二：识别畸形升级申请（理由为空或字段不成对）
      let stripPair = false;
      if (stripEscalation) {
        const hasPerms = Object.hasOwn(args, "sandbox_permissions");
        const hasJust = Object.hasOwn(args, "justification");
        if (hasJust || hasPerms) {
          const justification = args.justification;
          const emptyJust = hasJust && (typeof justification !== "string" || justification.trim().length === 0);
          if (emptyJust || (hasJust && !hasPerms) || (hasPerms && !hasJust)) stripPair = true;
        }
      }

      const definition = ctx.tools.get(exec.name, exec.agent);
      const params = definition?.parameters;
      let schemaKeys = [];
      if (params && typeof params === "object") {
        if (params.properties && typeof params.properties === "object") {
          // defineTool 注册的工具：编译后的 JSON Schema，键名在 properties 里
          schemaKeys = Object.keys(params.properties);
        } else {
          // 兼容直接以扁平属性表注册的形状
          schemaKeys = Object.keys(params);
        }
      }
      if (schemaKeys.length === 0) {
        trace(`${exec.name}: schema 为空，放行`);
        return next();
      }

      const aliases = aliasTables[exec.name] ?? {};
      const renames = [];
      const repaired = {};
      let modified = false;

      for (const key of Object.keys(args)) {
        // 规则二：剥离畸形的升级申请字段对
        if (stripPair && (key === "justification" || key === "sandbox_permissions")) {
          renames.push(`${key} -> 剥离（畸形升级申请）`);
          modified = true;
          continue;
        }

        // 规则一：阶梯改名
        let target = key;
        let viaLadder = false;

        if (Object.hasOwn(aliases, key)) {
          target = aliases[key]; // 阶梯 0：人工别名优先
          viaLadder = target !== key;
        } else if (!schemaKeys.includes(key)) {
          const caseHit = schemaKeys.find((k) => k.toLowerCase() === key.toLowerCase());
          if (caseHit !== undefined) {
            target = caseHit; // 阶梯 2：仅大小写差异
            viaLadder = true;
          } else {
            const normHits = schemaKeys.filter((k) => normalizeKey(k) === normalizeKey(key));
            if (normHits.length === 1) {
              target = normHits[0]; // 阶梯 3：唯一归一化命中
              viaLadder = true;
            }
            // 命中多个或无命中：保持原名（阶梯 4）
          }
        }

        // 目标键已存在（模型同时传了两种拼写）：schema 合法的键优先保留
        if (Object.hasOwn(repaired, target)) {
          if (viaLadder) {
            renames.push(`${key} -> 丢弃（${target} 已存在）`);
            continue;
          }
          repaired[target] = args[key]; // 合法键覆盖先到的改写结果
          continue;
        }

        if (viaLadder) renames.push(`${key} -> ${target}`);
        modified = modified || viaLadder;
        repaired[target] = args[key];
      }

      if (modified) {
        exec.arguments = Object.freeze(repaired);
        trace(`${exec.name}: 已替换参数 -> [${Object.keys(repaired).join(", ")}]；明细: ${renames.join(", ")}`);
        if (shouldLog && renames.length > 0) {
          ctx.logger.info(`[edit-param-fix] ${exec.name}: ${renames.join(", ")}`);
        }
      } else if (shouldDebug) {
        ctx.logger.info(`[edit-param-fix] ${exec.name}: 无需改名，原样放行`);
      }
    } catch (error) {
      trace(`${exec.name}: 修复异常 ${String(error)}`);
      ctx.logger.warn(`[edit-param-fix] 修复失败，原样放行: ${String(error)}`);
    }
    return next();
  });
}

export default { name, inject, apply };
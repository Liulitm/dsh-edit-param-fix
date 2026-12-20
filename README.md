# dsh-edit-param-fix

> 开发说明：本插件由 DeepSeek 开发，代码没有经过人类审查或手动修改。
>
> Development note: this plugin was developed by DeepSeek; the code has not been reviewed or manually edited by humans.

修复工具调用的参数名。中转站会把模型输出里的蛇形参数键改成驼峰（`file_path` 变成 `filePath`），工具端校验随即失败。插件在工具执行前按该工具声明的参数名把键改回去，当前只拦截 `edit`。

## 改名规则

插件从 `ctx.tools.get` 读取工具声明的参数名，按顺序匹配，命中唯一目标才改名：

- 配置了 `aliases` 精确映射时，按映射改名。
- 键名本来就在 schema 里，原样保留，保护原生驼峰参数。
- 忽略大小写后唯一命中，改名。
- 去掉下划线和连字符再忽略大小写，唯一命中则改名。
- 没有唯一命中就原样放行，不猜。

模型同时传了驼峰和蛇形两种拼写时，schema 里合法的那个键优先保留。

## 畸形升级申请

`sandbox_permissions` 和 `justification` 是一对权限升级字段，应当成对出现且理由非空。理由为空，或者只出现其中一个，插件会把这一对字段整对剥离，降级为普通调用。调用确实需要升级时会收到标准沙箱拒绝和升级提示，模型带上真实理由重试，审批流程不变。

## 配置

插件挂在宿主平面，对所有会话生效。在 profile 的 `cordis.patch.yml` 里把这一行设为 `disabled: true` 即可停用：

```yaml
- id: edit-param-fix
  disabled: true
```

插件配置可选项：

| 项 | 默认值 | 作用 |
| --- | --- | --- |
| `tools` | `["edit"]` | 需要拦截的工具名 |
| `aliases` | `{}` | 按工具名写的精确键名映射，优先于阶梯匹配 |
| `logRenames` | `true` | 把改名明细写进应用日志 |
| `stripEscalation` | `true` | 剥离畸形升级申请 |
| `debug` | `false` | 无需改名时也记一条日志 |

挂载和拦截明细会写到插件目录的 `debug.log`。修复过程出错时带着原始参数继续，不阻断调用。

## 安装

```
dsh plugin --profile desktop add dsh-edit-param-fix
```

从本地目录安装：

```
dsh plugin --profile desktop add D:\dsh-plugins\dsh-edit-param-fix
```

## 许可证

MIT。

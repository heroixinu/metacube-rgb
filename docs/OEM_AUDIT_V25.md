# MetaCube M11-HPT 原厂程序全面并行复核与配置中心重构（v2.5.0）

本次复核直接解包并反汇编分析用户提供的原始安装包：
`C:\Users\J-Wan\Downloads\M11驱动程序V2.0\M11驱动程序\Driver\ControlCenter\ControlCenter.exe`（Inno Setup 6.3.0），提取并完整反汇编其中的 `.NET 6` 程序集 `玄机中枢.dll`（`FILEVER = 1.0.4`）与 Windows 后台服务 `ControlCenterService.exe`。

---

## 一、原厂程序逐项并行复核结果

| 模块 | 原厂实现（`玄机中枢.dll` / `ControlCenterService.exe`） | 当前实现核对（v2.4.7 → v2.5.0） | 结论与调整 |
|---|---|---|---|
| **WMI 调用层** | `BLD.WMIOperation.WMIMethodServices` 调用 `root\WMI` `MICommonInterface` (`MiInterface`)；32 字节数据包 `byte[1]=0xFA(Get)/0xFB(Set)`、`byte[3]=function`，失败返回默认值不抛异常 | `metacube_ambient.c` 绑定 GUID `B60BFB48-3E5B-49E4-A0E9-8CFFE1B3434B`，严格要求 `00 80 00 0F` 头校验并在每次 SET 后执行 GET 回读校验 | **核对一致且更严谨**（保留 SET 后回读校验） |
| **氛围灯协议 (`0x0F`)** | 模式 `Breath=2 / Steady=3 / Spin=4 / Close=5`；`byte[5]=颜色数(1..6)`；`byte[6..23]=6×RGB`；`byte[24]=亮度`（`OverLightSlider` 0–10，松开后 `min(255, level*26)`，回读 `ceil(val/26)`）；`byte[25]=SpinSpeedSlider` 0–10 整数；`byte[26]=方向(0/1)`；`byte[27]=CycleColor(0..11)`；`byte[28]=TransitColor(0/1)` | `core.py`、`app.js` 与原厂字节偏移及计算公式完全一致；发现驱动 `ambient_apply_store` 仍允许 `nums[2] > 255` | **已收紧内核驱动**：`metacube_ambient.c` 改为 `nums[2] > 10`，与原厂 `0..10` 范围对齐 |
| **性能模式 (`0x08`)** | `Turbo=0`、`Balance=1`、`Quiet=2`；`Quiet/Balance` 直接异步写入；`TurboMode_Click` 调用 `GetSystemPowerStatus().LineStatus == 1` 检查 AC，若通过再查 `NeverTips` 或弹窗 `FastestTipsDialog` | `metacube_ambient.c` 检查 `power_supply_is_system_supplied() == 1`；`web.py` / `app.js` 支持 `turbo_never_tips` 与确认弹窗 | **完全一致** |
| **按键灯 (`0x19`)** | `ButtonLightBrightness` 滑块 `0..3` 整数档，松开直接调用 `SetData_ButtonLightBrightness` 写入并同步记录 `_buttonLightData` | 旧版 Web 每次点击按键灯仍弹出 `confirm()` 二次确认 | **已对齐原厂**：取消多余确认弹窗，保留 `allow_writes` 安全门控与回读校验 |
| **双风扇读取 (`0x14`)** | 性能页每 `2000ms` 轮询 `GET 0x14`，大端解码 `(b[4]<<8)|b[5]` 与 `(b[6]<<8)|b[7]` 为 `MainFanSpeed`/`SmallFanSpeed`；`ControlCenterService` 与 `MainWindow` 均**无任何风扇 PWM 写入控件** | `metacube_ambient.c` 提供只读 `oem_fan_rpm_oem` (`0x14`) 及 `0x0d` 回退；Web 按 2s 节流轮询 | **完全一致**，继续保持风扇只读 |
| **开机恢复服务** | `ControlCenterService.exe` 在服务启动（`OnStart`）与用户登录（`OnSessionChange`）时读取 `DATFile`，同时发送 `0x0F` 氛围灯与 `0x19` 按键灯两条 WMI SET | 旧版仅通过 `/etc/metacube-rgb.conf` 恢复 `0x0F` 氛围灯，未保存/恢复按键灯 | **已补齐对齐**：开机配置 `/var/lib/metacube-rgb/boot.conf` 新增可选 `[platform] button_brightness`，保存和恢复均支持同步处理 `0x19` 按键灯 |
| **仅探测保留的功能** | `WMIMethodName` 枚举含 `GPUMode(9)`、`FnLock(11)`、`TPLock(12)`、`RGBKeyboard*(10,16,17,18)`、`CPUPower(23)`；M11 主窗口仅在 `WMI_METHOD_DEMO` 测试函数出现，未接入 UI | `metacube_ambient.c` 与诊断页仅保留按需只读探测，未对未验证功能开放写入 | **安全边界保持不变** |

---

## 二、精简启动变量与 Web 页面配置中心

### 移除的零散变量 / 文件
1. **环境变量全面精简**：移除运行时 `METACUBE_WEB_HOST`、`METACUBE_WEB_PORT`、`METACUBE_WEB_TOKEN_FILE`、`METACUBE_LOCK_SPEED_CUSTOMIZATION`、`METACUBE_EXPERIMENTAL_OEM_READS`。
2. **废弃环境文件与旧参数**：`systemd/metacube-rgb-web.service` 移除 `EnvironmentFile=-/etc/default/metacube-rgb-web`；`install.sh` 移除 `--enable-platform-writes` 与 `allow_platform_writes` 的显式依赖（内核模块仅保留沉默兼容项），默认启用 `allow_writes=1`（并将 sysfs 权限开放为 `0644` 以便 Web 端直接热切换）。
3. **CLI 精简**：`metacube-rgb web` 移除 `--token-file`，保留最少前台覆盖参数（`--host` / `--port` / `--demo` / `--show-token`），新增统一 `metacube-rgb config [show|set|reset]`。

### 统一持久化与页面配置开放
- 新增持久化配置 `/var/lib/metacube-rgb/settings.json`（`0600`），集中管理：
  - `firmware_writes`：全局固件写入开关（实时同步内核 `allow_writes`）
  - `lock_speed_to_safe`：锁定 RGB 速度为已实机验证的安全值 `2`
  - `experimental_oem_reads`：硬件诊断页启用实验性键盘 WMI 只读探测（`0x10`/`0x12`）
  - `turbo_never_tips`：切换狂暴模式时不再弹出确认框（AC 在线检查始终强制保留）
  - `boot_restore_include_button`：保存开机配置时是否包含按键灯亮度
  - `web_host` / `web_port`：Web 控制台监听地址与端口
- Web 控制台新增第 5 个标签页 **「系统配置」**：
  - 支持页面直接切换上述所有开关与 Web 监听地址/端口、保存/立即应用开机配置（含按键灯），并查看与一键恢复最近 10 次 RGB 写入前自动备份。

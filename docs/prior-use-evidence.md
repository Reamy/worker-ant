# 在先使用固证台账（Prior-Use Evidence）

> 依据：`business-plan/plans/biz_20261008.md` §3.2 —— R2 不注册商标，改用《商标法》§59(3) **在先使用权**对冲。
> **《商标法》§59(3)**：在商标注册人**申请注册前**，他人已在同一种或类似商品上**先于**商标注册人使用相同或近似商标的，
> 注册商标专用权人**无权禁止**该使用人在**原使用范围内**继续使用该商标。
> ⚠ 这是**抗辩权**，**不是**排他权：保的是「**你能继续用自己的名字**」，**不保**「别人不能用这个名字」。
>
> **本仓公开使用的标识（两枚都纳入保护范围）**：「工蚁」／「Worker Ant」。
>
> **留痕纪律**：**从首发当日起**追加；**只追加、不修改历史行**（改了就自毁证据力）。
> **主证据**仍是公开仓 / 发行版本身（GitHub release 的 UTC 时间戳不可改、tag 可验）；
> 本文件是**冗余备份**，防单一平台失效。
> 「固证时刻」为 **commit 提交时刻的真 UTC**（由 epoch 换算，**不是**钟面照抄）。
> 「备注」写明该行性质：**首发行**（首次公开发布，§59(3) 起点）／**预登记**（公开发布前的代码存在固证）／其它。

<!-- prettier-ignore -->
| #   | 固证时刻(UTC)        | tag | commit   | 仓 URL                              | 标识              | 备注                                                                                                                           |
| --- | -------------------- | --- | -------- | ----------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | 2026-10-07T02:21:32Z | —   | 80cefa0b | https://github.com/Reamy/worker-ant | 工蚁 / Worker Ant | 预登记——本仓尚无 tag、公开发布未发生；此为**代码存在**固证。首次公开发布日须**另追加「首发行」**，该行才是 §59(3) 的起点凭据。 |
| 2   | 2026-10-11T14:58:39Z | —      | 131b2084 | https://github.com/Reamy/worker-ant                     | 工蚁 / Worker Ant | **首发行**——公开仓首次推送（commit `131b2084f6235f11b76da86c5ac72406ce095196`，Actions run `38149374328` 于 14:58:52Z 创建）。该提交此后被 `--push --force` 移出分支，仅可按 SHA 取回；**§59(3) 起点以此行为准**。                                               |
| 3   | 2026-10-16T12:59:24Z | v0.1.0 | 60ce2755 | https://github.com/Reamy/worker-ant/releases/tag/v0.1.0 | 工蚁 / Worker Ant | **v0.1.0 发布**——Release id `413339520`，首次 `published_at` 2026-10-15T01:51:53Z（0 个二进制资产）；当前 tag 对象 `d8182135…` → commit `60ce2755…`（2026-10-16T12:59:24Z，tag 重指后的快照）。                                                                  |
| 4   | 2026-10-24T07:25:43Z | v0.2.0 | 1784755  | https://github.com/Reamy/worker-ant/releases/tag/v0.2.0 | 工蚁 / Worker Ant | **v0.2.0 发布**——Release id `422583332`，`published_at` 2026-10-24T07:27:18Z；tag 对象 `79c8cfb9…`（tagger 07:26:07Z）。资产：`worker-ant-0.2.0-mac-arm64.dmg`（141,303,051 字节，sha256 `89e1155…b5672`）、`.zip`（139,992,366 字节，sha256 `59af7cc…51865`）。 |
| 5   | 2026-10-24T09:05:41Z | v0.2.0 | 873b44f  | https://github.com/Reamy/worker-ant/releases/tag/v0.2.0 | 工蚁 / Worker Ant | **v0.2.0 快照重指**——新快照 `873b44f0a07c358772486a0a1c685ded71ae4cba`（提交 09:04:07Z，**0 父**，683 文件，tree `39f54eac…`）取代 `1784755`；tag 对象 `8c106b8a…`（tagger 09:05:41Z）；Release id `422583332` 与两份资产（sha256 不变）保留。CI run `40080521083`、OSS Gate run `40080596812` 均 success。 |
| 6   | 2026-11-13T14:46:50Z | v0.6.0 | 025682a8 | https://github.com/Reamy/worker-ant/releases/tag/v0.6.0 | 工蚁 / Worker Ant | **v0.6.0 发布**——Release id `444330285`，`published_at` 2026-11-13T14:32:05Z；tag 对象 `93be97a4…`（tagger 14:46:50Z，因 format-check 修复后同批重指）。资产 5 份 + `SHA256SUMS.txt`：dmg 144,840,351（`7a77b8d…a7979`）、zip 142,438,694（`f707add…dfaf0`）、exe 114,907,298（`0c58df6…9859f`）、AppImage 142,789,320（`a71d28b…2a54a`）、deb 92,144,340（`43aacd9…983ce`）。CI run `43443190978`（format-check 红，已修）→ `43445955312`；OSS Gate `43443293056` success。**本行备注：v0.2.1–v0.5.0 各版未在台账补行**（以 GitHub Release `published_at` 为准），此处如实标注，不改动历史行。 |
| 7   | 2026-11-15T11:23:00Z | v0.7.0 | d0efde4f | https://github.com/Reamy/worker-ant/releases/tag/v0.7.0 | 工蚁 / Worker Ant | **v0.7.0 发布**——Release id `446004858`，`published_at` 2026-11-15T11:25:08Z；tag 对象 `9cb8420f…`（tagger 11:23:17Z）。资产 5 份 + `SHA256SUMS.txt`：dmg 144,922,085（`bb7ba1f…c5049`）、zip 142,505,275（`e07df28…5634b`）、exe 114,976,308（`0b01c1e…ab0f`）、AppImage 142,867,047（`68946b4…0054a`）、deb 92,204,364（`f50348b…1b5b9`）。CI run `43708672283` success；OSS Gate `43708690851` success；macOS 公证 `Accepted`（包内应用 `spctl`：`accepted / Notarized Developer ID`）。 |
| 8   | 2026-11-21T14:28:38Z | v0.8.0 | b5a8a65 | https://github.com/Reamy/worker-ant/releases/tag/v0.8.0 | 工蚁 / Worker Ant | **v0.8.0 发布**——Release id `453748019`，`published_at` 2026-11-21T14:28:38Z；tag `v0.8.0` → commit `b5a8a659a325668085e9e74b3ee651bedd508124`（首次推送 `4280d2e` 因导出树前缀错误被 force-replace；Release 资产未变）。资产 5 份 + `SHA256SUMS.txt`：dmg 145,212,814（`972730f…`）、zip 142,791,173（`f66002f…`）、exe 115,184,123（`8b8a621…`）、AppImage 143,162,098（`b8763b8…`）、deb 92,413,226（`4a1cef4…`）。macOS `spctl`：`accepted / Notarized Developer ID`（Team XRZNWLDU86）；Windows / Linux 未签名。OSS Gate run `44915032767` success；CI format-check 首轮红（3 个 `ans-server` 文件），已格式化后重跑。 |
| 9   | 2026-11-22T07:36:14Z | v0.9.0 | c04f97a | https://github.com/Reamy/worker-ant/releases/tag/v0.9.0 | 工蚁 / Worker Ant | **v0.9.0 发布**——Release id `454279771`，`published_at` 2026-11-22T07:36:14Z；tag `v0.9.0`（轻量）→ commit `c04f97a398296dc01adb0035dda3bc47a477ee67`（公开仓增量一枚提交，`13d9946 → c04f97a`，1010 文件）。资产 5 份 + `SHA256SUMS.txt`：dmg 144,881,846（`89fc371…`）、zip 142,834,956（`b099355…`）、exe 115,223,512（`b985070…`）、AppImage 143,215,578（`1036e7e…`）、deb 92,449,476（`204e9a6…`）。macOS `spctl`：`accepted / Notarized Developer ID`（Team XRZNWLDU86）；Windows / Linux 未签名。CI run `44998092662` success；OSS Gate `44998991464` success；全量回归 234 脚本 / 23,962 断言 / 0 失败。 |

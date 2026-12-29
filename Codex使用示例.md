# 给论文项目的 Codex 维护说明

以下段落可按需放入论文项目的 `AGENTS.md`。把工具路径改为本机的实际位置，保留项目原有规则。

一次性任务可以直接使用 [旧版升级提示词](旧版升级提示词.md) 或 [首次使用提示词](首次使用提示词.md)。

## 维护跨层模块

优先沿用用户已命名的模块。`summary` 显示模块总数，`module list` 列出模块 ID 和成员数，`module show 模块ID` 查看成员及设备。`graph` 中每个 `modules` 条目包含 `id`、`name` 和原节点 `ids`。不要把模块 ID、堆叠 ID 或自动分支当成文件节点。以下操作均针对已登记节点，示例路径要用项目里的真实路径替换。

```powershell
$RL = 'D:\工具\Research Lineage\research.py'
$P = 'D:\论文项目'
python -X utf8 $RL -p $P module list
python -X utf8 $RL -p $P module create --name "网络构建" --member raw/company.csv --member scripts/build.py --member data/network.csv --dry-run
```

先核对预览，归属清楚再去掉 `--dry-run`。已有模块用 `module update 模块ID --name 新名称` 改名。若同时传入 `--member`，提交的清单将替换整个成员集合。向已有模块增补成员用 `module move 模块ID --member 节点ID --dry-run` 核对转移清单，移空会解散原模块。`module remove 模块ID` 仅解散分组。不要擅自改动已有的人工归属。路径对应多个设备时用原节点 ID。新扫描出来的文件默认未分组。

## 升级时快速接手

项目很大时使用 `lookup 文件名或路径片段 --limit 5`，再用 `lookup 原节点ID --links both --limit 5` 读取直接关系。需要检查磁盘变化时先用 `scan --dry-run --limit 5`。只在需要更新记录时运行 `scan --changes --limit 5`。批量分组支持 `--members-file 清单路径`，每行一个原节点 ID，使用 UTF-8 保存到论文目录外。`module update` 提供清单会替换全部成员。

向智能体说明新版工具的路径，并给出以下指令。

> 保留原项目根目录的整个 .lineage，直接用新版 research.py -p 项目根目录 summary 检查记录计数。升级本身不需要重新分析脚本、不需要 scan、不需要把整个 graph 输出到对话。旧关系和笔记继续使用。只在有明确设备依据时补写设备字段，先用 device 预览变更数量。没有设备依据的旧文件保留未标注。

> 年度堆叠由界面按已登记的文件路径计算。继续按每个原始文件的 ID 记录输入、输出、运行和笔记。无需新建代表整组的节点，也不要为分组改名、移动文件或重连关系。新增年份后按正常流程扫描项目，原有命名规则会自动匹配。遇到名称变化，可在“文件堆叠 → 命名规则”中核对预览。

`graph` 的 `stacks` 字段记录开关、手动分组和已保存的规则。旧版的 `expanded` 字段保留以便兼容，新版翻阅卡片不会写入该字段。总览分支和自动识别的卡片仅在浏览器里生成。检索某一年时，按 `path` 或 `remote_path` 和 `device` 查找原始文件，使用 `edges` 中的原始关系。不要把总览中相邻的两个分组视为所有成员彼此相关。新版静态解析支持部分 Python 年份循环，只有需要补查路径证据时才需为此重新运行 `scan`。

在原论文根目录用 PowerShell 运行。这里的设备与路径是示例，按实际分工替换。

```powershell
$RL = 'D:\工具\Research Lineage\research.py'
python $RL -p . summary
python $RL -p . device desktop --prefix data/raw --dry-run
python $RL -p . device desktop --prefix data/raw
python $RL -p . device Surface --prefix paper
python $RL -p . summary
```

`device` 会直接修改原节点的设备信息，默认只补空白。若已有目标节点 ID，也可用 `device desktop --id 节点ID`。只有远端存在、尚未在图中登记的文件才需要新建节点。下面示例用返回的 ID 跨设备连线，请先确认关系属实。

```powershell
$raw = python $RL -p . add --device desktop --remote-path "D:\数据库\企业.csv" --kind raw
$script = python $RL -p . add --device desktop --remote-path "D:\分析\清洗.py" --kind script
python $RL -p . link $raw input $script
```

工具不会主动建立 SSH 连接。若在另一端单独运行 Research Lineage，那里的数据库不会自动合并到本项目。请选定一个项目目录作为记录主库。

## 日常研究过程记录

使用 Research Lineage 记录论文项目中的数据处理。在项目根目录运行 PowerShell 命令，先设置工具入口。

```powershell
$RL = 'D:\工具\Research Lineage\research.py'
python $RL -p . scan
```

- 修改脚本前扫描一次，保留原版本快照。修改后再扫描。涉及研究口径变化时，记录改动、理由、影响的表格和对应章节。作者尚未说明的动机写为“待作者确认”。
- 执行已获授权的数据处理任务时，用 `run` 包装原命令，显式声明每个输入和输出。运行会真实执行脚本，不要为补录历史而重复运行。示例中的文件名和参数按任务替换。
- 保留原始数据。对于同一方法的不同口径，输出分别命名。从旧版向新版添加 `version` 关系。确认一张结果表已用于正文时，用 `cite` 指向相应的正文文件或结论节点。
- 检查返回码、日志及结果文件。成功后用 `graph` 查询记录，汇报本次运行 ID、核验结果、仍需作者核查的内容。不要擅自确认扫描猜测或修改作者原有的笔记。

```powershell
python $RL -p . run scripts/network_v2.py -i raw/patents.csv -i raw/firms.csv -o data/network_v2.csv --note "排除涉及 D44 的合作，供稳健性检验使用"
python $RL -p . link scripts/network_v1.py version scripts/network_v2.py
python $RL -p . link results/table2.tex cite main.tex
python $RL -p . graph
```

# 技术调研 HTML 报告生成指南

## 快速开始

### 1. 生成报告

```bash
python3 scripts/generate_html_report.py -i report_data.json -o report.html
```

### 2. JSON 数据结构

选型示例见 `references/report-data.example.json`。架构评审可以只导出结论和对应证据。

```json
{
  "metadata": {
    "title": "超时重试协议评审"
  },
  "executive_summary": {
    "conclusion": "已定。当前协议不能保证一次告警只执行一次恢复。",
    "findings": ["E1，示例重放记录的第 2、4 行。同一告警产生两次已生效的恢复操作，违反单次执行承诺。"]
  }
}
```

### 3. 报告特性

- ✓ 专业封面（渐变背景 + 动画网格）
- ✓ 交互式目录（平滑滚动）
- ✓ 响应式布局（支持移动端）
- ✓ 数据可视化（置信度条动画）
- ✓ 打印友好（分页优化）
- ✓ 单文件分享（无外部依赖）

### 4. 在 `damn` 中导出

用户明确要求 HTML 或 Markdown 时，用已有证据整理 JSON 并运行对应生成器。导出按实际数据选择章节。报告封面仅使用标题、副标题和日期，旧输入中的 `metadata.author` 不参与展示。证据的来源名称与定位保留在正文。

[CmdletBinding()]
param([switch]$Local)
$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Wrangler = Join-Path $RepoRoot "node_modules\.bin\wrangler.cmd"
$Target = if ($Local) { "--local" } else { "--remote" }
$Sql = (Get-Content (Join-Path $PSScriptRoot "product-metrics.sql")) -join " "
$Output = & $Wrangler d1 execute deck-watashi $Target --json --command $Sql
if ($LASTEXITCODE -ne 0) { throw "D1 metrics query failed" }
$Row = ((($Output -join [Environment]::NewLine) | ConvertFrom-Json)[0]).results[0]
function Get-Percent([int]$Numerator, [int]$Denominator) {
    if ($Denominator -eq 0) { return $null }
    return [Math]::Round(($Numerator / $Denominator) * 100, 1)
}
$Visitors = [int]$Row.visitors
$Viewers = [int]$Row.viewers
[ordered]@{
    generated_at = (Get-Date).ToUniversalTime().ToString("o")
    service = "deck-watashi"
    environment = if ($Local) { "local" } else { "production" }
    funnel = [ordered]@{
        visitors = $Visitors
        searchers = [int]$Row.searchers
        creators = [int]$Row.creators
        viewers = $Viewers
        copiers = [int]$Row.copiers
        reactors = [int]$Row.reactors
        source_users = [int]$Row.source_users
        returned = [int]$Row.returned
    }
    inventory = [ordered]@{
        active_decks = [int]$Row.active_decks
        hidden_decks = [int]$Row.hidden_decks
        reports = [int]$Row.reports
        decks_with_three_viewers = [int]$Row.decks_with_three_viewers
        decks_with_two_copiers = [int]$Row.decks_with_two_copiers
        qualified_decks = [int]$Row.qualified_decks
    }
    rates = [ordered]@{
        view_percent = Get-Percent $Viewers $Visitors
        copy_percent = Get-Percent ([int]$Row.copiers) $Viewers
        create_percent = Get-Percent ([int]$Row.creators) $Visitors
    }
} | ConvertTo-Json -Depth 4


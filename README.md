# Forever Terminal

A market screener for **WoW Forever** auction house commodities. It follows the MetaTrader 5 layout and adds TradeSkillMaster-style tools. Market data comes from the [Umbral Market API](https://umbralmarket.com/forever/developers) (`https://umbralmarket.com/api/forever/v1`).

## Run

```bash
python3 server.py          # then open http://127.0.0.1:8765
# or double-click start.command (macOS)
```

You only need Python 3.9 or newer, with no packages to install. The server serves the page and proxies the API. It names the tool in its User-Agent, caches responses for 5 to 60 minutes, merges identical requests into one, and backs off on HTTP 429. **Refresh** (or F5) skips the caches and pulls the auction house and the open chart's history again; an answer under a minute old is reused, so repeated clicks do not hammer the API. This keeps the app within the API terms: one request per auction house per hour is enough.

The API serves hourly history for the last 7 days only, and daily history for up to 90 days. Older hours cannot be fetched. The server therefore saves every hourly history it fetches to `archive/hourly/`, and a background job refreshes the archive of every Market Watch item every 6 hours (one request per item, 2 seconds apart), even while no browser is open. H1 and H4 then show hourly bars for everything archived and daily bars before that. The Market Watch column **Hourly since** shows how far back each item's hourly data goes. The archive is for your own use and is never re-published.

## MetaTrader 5 conventions

| MT5 | Here |
|---|---|
| Trade server | Region, realm type (PvE/PvP/RP/RP-PvP) and house (Alliance, Horde, Blackwater) |
| Market Watch | A Toolbox tab (bottom): your watchlist with Ask (lowest buyout), Market, Spread, 24h and 7d change, Supply and Sold/day. A row flashes when its price changes on a new scan. `Ctrl+M` opens it |
| Navigator | A Toolbox tab: item class and subclass tree with counts. Picking one filters the Screener |
| Chart | Complete history on every timeframe. H1 and H4 draw hourly bars where hourly scans exist and daily bars before that, with a marked seam. D1 and W1 are daily; where hourly scans cover a day, its candle shows the true intraday high and low. Bars, candles, line or area chart; bars, candles, line or area chart; wheel to zoom, drag to scroll, double-click to reset |
| Indicators | MA(20), EMA(9), Bollinger(20,2), Ask line, Median line, Supply bars at the foot of the price chart, and VPA and RSI(14) sub-windows |
| Weekdays | **Sun** shades Sundays (gold) and **Tue** shades Tuesdays (blue) across all panes, so weekly patterns stand out. Not on W1 |
| Day H/L | On hourly charts, dashed lines at each day's high (green) and low (red) of the market value, with a dot on the bar that set it. The Data Window adds the day's high, low and lowest buyout |
| Supply | Units offered per bar (hourly snapshot on H1; average over the bar on H4, D1 and W1), drawn under each candle in the candle's colour, with MA(20). Hover over the bars to read the count on the price axis. The Data Window adds units that appeared (**new**) and disappeared (**gone**: sold, expired or cancelled) between scans |
| Data Window | OHLC and indicator values under the crosshair, plus item statistics |
| Toolbox | Market Watch, Navigator, Screener, Deals, Crafting, Groups, Ledger, Alerts and Journal tabs; drag the top edge to resize |
| Alerts | Ask, Market, 24h %, RSI, Z-score or Supply above or below a level. Shown as lines on the chart; each fires a sound, a toast and an optional desktop notification, then re-arms once the condition clears |
| Profiles | The whole workspace is saved in localStorage |
| Hotkeys | `/` find, `Alt+1/2/3` chart type, `+ −` zoom, `Ctrl+M` Market Watch, `Ctrl+D/T` panels, `Ins` add to watch, `A` alert, `F5` refresh, `F1` help |

**VPA (volume price action)** compares each bar's volume with its MA(20) and colours it by how price and supply moved together. On an auction house the listings are the sell side, so:

| Class | Price | Units offered | Reading |
|---|---|---|---|
| Demand | up | down | Buyers are clearing listings |
| Absorption | up | ≥ 1.3× average | Price rises despite heavy supply: strong buying |
| Re-price | up | flat or up | Sellers are lifting their asks |
| Supply flood | down | up | New units pour in and push the price down |
| Undercut | down | flat or down | Sellers cut prices without adding units |

Price moves under 0.5% count as neutral, and supply moves under 3% as unchanged. Chart markers show the notable bars: ▼ supply flood at ≥ 1.3× volume, ▲ green for absorption, ▲ blue for a supply dry-up (demand at ≤ 0.75× volume).

How the data is mapped: each candle is close to close on the market value (the average of the cheapest 15% of units); **Ask** is the lowest buyout; **Volume** is the number of units listed (offered), because the API reports listings, not sales. The auction house has no trades with prices and volumes, so the OHLC candles are built from successive scans.

## Screener

Columns: Ask, Market, Median, Spread, 24h / 7d / 30d change, RSI, Z-score, volatility, Supply and its change, Sold/day and Sale rate (TSM), Turnover/day, Days of supply, Flip margin, a Custom price, and a Signal (mean reversion on Z-score and RSI). Z-score, volatility and Flip use a 14-day window, so the extreme prices of launch week do not skew them. You can start from a preset (movers, oversold or overbought, below or above the mean, flips, supply shock, most liquid, buy or sell signals) and add your own conditions.

## TradeSkillMaster-style tools

- **Custom price strings**, used across the whole app, e.g. `max(80% avgsale, 2g 50s)` or `first(custom, min(minbuyout, market))`.
  - Sources: `minbuyout market median avgsale sma30 ref14 low30 high30 crafting custom soldperday salerate qty`. TSM names such as `dbmarket`, `dbminbuyout` and `dbregionsaleavg` work as aliases, and `market(2589)` reads another item.
  - Functions: `min max avg first round floor ceil`.
- **Crafting**: every recipe priced by your reagent and value strings, showing cost, profit, margin and profit per day. Click a recipe for its reagent breakdown and a shopping list. You can set your own price for any reagent, for example vendor-bought ones like Crystal Vial.
- **Deals**: a sniper that lists items with an ask below a set % of a value string, filtered by liquidity, plus every item that meets a group's Shopping operation.
- **Groups & Operations**: an Auctioning operation (min, normal and max price, undercut, and what to do below the minimum) tells you what to post each item at. A Shopping operation sets the most you will pay.
- **Ledger**: record purchases, sales, expenses and income to see average cost, realised P/L, holdings at market value and unrealised P/L. Export to CSV.

## API terms

Every view shows the **Data by Umbral Market** link, and item names link to their pages on umbralmarket.com, as the terms require. Do not resell the data or re-publish it as a price feed.

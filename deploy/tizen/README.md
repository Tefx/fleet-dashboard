# Fleet Dashboard for Samsung The Frame

This Tizen 6.5+ shell displays a Fleet Hub that supports the `embed=tizen` iframe bridge. It does not bundle or start the hub. Put the TV and the hub on the same trusted LAN, and configure the hub to accept requests at the address the TV will use.

## Build and sideload

1. On `workstation`, install Node.js, `xmllint`, and `zip`. Run the package check from the repository root:
   ```sh
   bash deploy/tizen/build-wgt.sh --check
   ```
2. Run `bash deploy/tizen/build-wgt.sh` for an unsigned staging ZIP in `deploy/tizen/build/`. The ZIP is for inspection, not installation. Optionally add `--default-hub http://192.168.1.50:4790` to put an origin-only seed in the staged package. It never writes to the source tree or embeds credentials.
3. For TV installation, install Tizen Studio with the Samsung TV and Samsung Certificate extensions. Create a Samsung TV certificate profile and authorize the TV's device ID in its distributor certificate. Enable Developer Mode on the TV, enter the workstation's IP, restart the TV, and connect to it with Tizen Studio Device Manager.
4. Sign and install with your configured profile and connected TV target:
   ```sh
   bash deploy/tizen/build-wgt.sh --profile tv-dev
   tizen install -n FleetDashboard.wgt -t frame-tv -- deploy/tizen/build
   ```
   Launch **Fleet Dashboard** from the TV app list. The wrapper shows the Fleet splash while the dashboard starts.

## Hub & Display setup

**Scan LAN** checks remembered origins, the optional seed, and the TV's IPv4 `/24` on port `4790`. The shell opens a hub automatically only when it finds one ready hub and no other candidates. Authentication-required results open **Manual Entry**. You can also use it for an address outside the current subnet, such as `https://rex.example.com`. Tokens are not saved or transferred to a replacement address. Prefer a trusted HTTPS origin: plain HTTP does not protect tokens in transit. The shell must be able to read `/health` from the widget; if an intervening proxy enforces cross-origin rules, configure it for your TV deployment. An iframe that never confirms readiness returns to Setup, including when a proxy replaces the iframe with an error page.

On the dashboard, press Up to reach Group, then Left and Select to open **Display**. Press Up twice if page controls appear. Use Left or Right to switch **Theme** (Day, Night or Auto), **Layout** (Auto, Scroll or Standard), **Paper light** (Original, Soft or Low) and **Long scroll** (Stay, Tour or Manual). Press Back to finish. Auto theme follows the device clock at 07:00 and 19:00. Paper light affects only dashboard pixels. The dashboard remembers choices for this hub address when storage is available. On an overflowing scroll, use Left and Right to browse or press Down to reach the avatar index.

Choose **Trends** in the top controls to browse recorded fleet activity and host sensors. From Group, press Left twice and Select. Use Left or Right on **Host** to choose a machine, then press Select to inspect its timeline. Left and Right move the time cursor across all metrics. Select zooms into its interval and Back restores the previous window. Up and Down move between controls and Channel + or − scrolls the results. Back from the original time window returns to the live wallboard. The direct TV history URL is `/?mode=tv&view=trends`.

**Display → TV setup** or Tools opens the shell. Its **Theme** stays with the TV across hub changes. A new selection here replaces the dashboard's local theme. **Screen Awake** defaults to **Smart**, which lets the system screensaver run when the dashboard dims. **Back** closes shell overlays. From the dashboard root it shows **Stay** and **Exit to TV**. The remote's dedicated Exit key remains under system control.

Run `node deploy/tizen/gen-assets.mjs` from the repository root to regenerate the launcher, splash and browser icons from the same Fleet mark. Pass an output directory to preview all generated assets without changing the shipped files.

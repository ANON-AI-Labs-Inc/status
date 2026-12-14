// Upptime mounts the service list and incident reports independently, including
// when returning from a history page. Use their rendered states, without polling.
(() => {
  function updateHeading(main, header, services, banner) {
    const heading = header.querySelector("h1");
    if (!heading) return;

    let state = "unknown";
    let title = "System status";
    if (services.querySelector(".down")) {
      state = "down";
      title = "Service outage";
    } else if (services.querySelector(".degraded")) {
      state = "degraded";
      title = "Degraded performance";
    } else if (main.querySelector(".down-active")) {
      state = "degraded";
      title = "Active incident";
    } else if (
      banner &&
      services.querySelector("article.up") &&
      !services.querySelector("article:not(.up)")
    ) {
      state = "up";
      title = "All systems operational";
    }
    if (banner) banner.hidden = true;
    header.dataset.state = state;
    heading.setAttribute("aria-live", "polite");
    if (heading.textContent !== title) heading.textContent = title;
  }

  function enhance(main) {
    // Upptime's history page labels every non-up state as "Down".
    const degraded = main.querySelector("h1 .tag.degraded");
    if (degraded && degraded.textContent !== "Degraded") degraded.textContent = "Degraded";

    const services = main.querySelector(".live-status");
    const header = main.querySelector("header");
    if (!services || !header) return;

    main.querySelector("form")?.setAttribute("aria-label", "Reporting period");
    // An incident can open before the summary has caught up.
    const banner = main.querySelector(":scope > article.up");
    for (const row of services.querySelectorAll("article")) {
      const title = row.querySelector("h4");
      if (!title) continue;

      let label = "Unknown";
      if (row.classList.contains("up")) label = banner ? "Operational" : "Last reported up";
      else if (row.classList.contains("down")) label = "Down";
      else if (row.classList.contains("degraded")) label = "Degraded";

      let state = title.querySelector(".service-state");
      if (!state) {
        state = document.createElement("span");
        state.className = "service-state";
        title.append(state);
      }
      if (state.textContent !== label) state.textContent = label;
    }

    updateHeading(main, header, services, banner);

    const history = main.querySelector(".live-status ~ section:last-child");
    if (history && !history.firstElementChild) {
      const heading = document.createElement("h2");
      heading.textContent = "Incident history";
      const empty = document.createElement("p");
      empty.className = "empty-history";
      empty.textContent = "No past incidents to report.";
      history.append(heading, empty);
    }
  }

  function start() {
    const main = document.querySelector("main");
    if (!main || main.dataset.serus) return;
    main.dataset.serus = "true";
    enhance(main);
    new MutationObserver(() => enhance(main)).observe(main, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

/* The apps on the desktop: name, colour, size and icon. */

export const GLYPHS = {
  vms: '<rect x="4" y="5" width="24" height="16" rx="2"/><path d="M11 27h10M16 21v6"/><path d="M12 13l3 3 5-6"/>',
  create: '<path d="M16 6v20M6 16h20"/>',
  monitor: '<path d="M4 17h6l3-9 5 16 3-7h7"/>',
  storage: '<ellipse cx="16" cy="8" rx="11" ry="4"/><path d="M5 8v16c0 2 5 4 11 4s11-2 11-4V8M5 16c0 2 5 4 11 4s11-2 11-4"/>',
  network: '<circle cx="16" cy="6" r="3"/><circle cx="6" cy="25" r="3"/><circle cx="26" cy="25" r="3"/><path d="M16 9v8M16 17H6v5M16 17h10v5"/>',
  backups: '<path d="M5 16a11 11 0 1 0 4-8.5L5 11V5"/><path d="M16 10v7l5 3"/>',
  health: '<path d="M16 27s-10-6-10-13a5.5 5.5 0 0 1 10-3 5.5 5.5 0 0 1 10 3c0 7-10 13-10 13z"/><path d="M9 16h4l2-4 3 7 2-3h3"/>',
  settings: '<path d="M5 9h4M15 9h12M5 16h12M23 16h4M5 23h2M13 23h14"/><circle cx="12" cy="9" r="3"/><circle cx="20" cy="16" r="3"/><circle cx="10" cy="23" r="3"/>',
  help: '<circle cx="16" cy="16" r="11"/><path d="M12.5 12.5a3.5 3.5 0 1 1 5 3.2c-1 .5-1.5 1.3-1.5 2.3v1"/><circle cx="16" cy="23" r=".6"/>',
};

export const APPS = {
  vms: { title: "VMs and Containers", color: "#0E7EA6", w: 920, h: 610 },
  create: { title: "Create", label: "Create a VM or container", color: "#178A5F", w: 560, h: 640 },
  monitor: { title: "Nodes", color: "#7A5AC8", w: 900, h: 620 },
  storage: { title: "Storage", color: "#B9680A", w: 760, h: 610 },
  network: { title: "Network", color: "#2F7A7E", w: 860, h: 580 },
  tasklog: { title: "All tasks", color: "#3C6E9E", w: 860, h: 610, noIcon: true },
  backups: { title: "Backups", color: "#C43838", w: 860, h: 610 },
  health: { title: "Health check", color: "#178A5F", w: 760, h: 640 },
  settings: { title: "Settings", color: "#56636E", w: 720, h: 620 },
  help: { title: "Help", color: "#3C6E9E", w: 820, h: 620 },
  terminal: { title: "Install updates", color: "#20262A", w: 860, h: 560, noIcon: true },
  console: { title: "Console", color: "#20262A", w: 980, h: 680, noIcon: true },
};

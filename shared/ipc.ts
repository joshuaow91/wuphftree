// Central registry of IPC channel names, shared by main and preload so the
// two never drift. Renderer never sees these strings directly — it talks to
// the typed `window.api` surface defined in the preload.

export const IPC = {
  claude: {
    getProjects: 'claude:getProjects',
    deleteSession: 'claude:deleteSession',
    killSession: 'claude:killSession',
    sessionTasks: 'claude:sessionTasks',
    sessionLinks: 'claude:sessionLinks',
    sessionShipped: 'claude:sessionShipped',
    cleanupPreflight: 'claude:cleanupPreflight',
    sessionPlan: 'claude:sessionPlan',
    sessionPlanPath: 'claude:sessionPlanPath',
    sessionTranscript: 'claude:sessionTranscript',
    sessionAgents: 'claude:sessionAgents',
    sessionEditedFiles: 'claude:sessionEditedFiles',
    sidebarUpdate: 'claude:sidebarUpdate' // main -> renderer push
  },
  // `!command` from the chat composer — the user's own shell, not a tool call.
  shell: {
    run: 'shell:run'
  },
  worktree: {
    listRepos: 'worktree:listRepos',
    add: 'worktree:add',
    remove: 'worktree:remove',
    branchOf: 'worktree:branchOf', // the live git branch at a cwd (session→stack key)
    cleanupStatus: 'worktree:cleanupStatus',
    cleanupRun: 'worktree:cleanupRun',
    cleanupSession: 'worktree:cleanupSession'
  },
  branch: {
    status: 'branch:status',
    pullDefault: 'branch:pullDefault',
    checkout: 'branch:checkout',
    delete: 'branch:delete',
    behindCommits: 'branch:behindCommits'
  },
  terminal: {
    create: 'terminal:create',
    write: 'terminal:write',
    resize: 'terminal:resize',
    kill: 'terminal:kill',
    killAndWait: 'terminal:killAndWait', // release a session writer before chat resumes it
    state: 'terminal:state', // main -> renderer push: agent state changed
    getBuffer: 'terminal:getBuffer',
    saveLayout: 'terminal:saveLayout',
    getLayout: 'terminal:getLayout',
    sessionFor: 'terminal:sessionFor',
    data: 'terminal:data', // main -> renderer push
    exit: 'terminal:exit' // main -> renderer push
  },
  sessionBinding: {
    get: 'sessionBinding:get', // one session's branch/worktrees binding
    ensure: 'sessionBinding:ensure', // get, deriving from cwd if it's a worktree
    all: 'sessionBinding:all', // every binding (for the Active Work hub)
    set: 'sessionBinding:set', // create/replace a session's binding
    addWorktree: 'sessionBinding:addWorktree', // lazily record a repo's worktree
    remove: 'sessionBinding:remove' // forget it (its branch + worktree are gone)
  },
  session: {
    startBound: 'session:startBound', // create worktrees + binding for a new bound session
    addRepo: 'session:addRepo', // pull a repo into a feature's binding (worktree + addWorktree)
    rekey: 'session:rekey'
  },
  chat: {
    send: 'chat:send',
    interrupt: 'chat:interrupt',
    // Push a message INTO the running turn, the way typing at the terminal does.
    steer: 'chat:steer',
    end: 'chat:end', // close the session (pane closed) — ends the streaming query
    handoff: 'chat:handoff', // release Codex's writer before opening the same thread in its TUI
    retryWriter: 'chat:retryWriter', // reacquire a Codex thread after its other client closes
    setModel: 'chat:setModel', // live model switch on the running streaming session
    setPermissionMode: 'chat:setPermissionMode', // live permission-mode switch
    models: 'chat:models',
    compact: 'chat:compact',
    clear: 'chat:clear',
    integrations: 'chat:integrations',
    respondPermission: 'chat:respondPermission',
    outstandingPermissions: 'chat:outstandingPermissions', // pending cards for a session (rehydrate on remount)
    backgroundTasks: 'chat:backgroundTasks', // live Claude background work (rehydrate on remount)
    queueList: 'chat:queueList',
    queueAdd: 'chat:queueAdd',
    queueUpdate: 'chat:queueUpdate',
    queueDelete: 'chat:queueDelete',
    queueReorder: 'chat:queueReorder',
    queueStart: 'chat:queueStart',
    reviewStart: 'chat:reviewStart',
    codexRequest: 'chat:codexRequest',
    event: 'chat:event', // main -> renderer push
    status: 'chat:status', // main -> renderer push: a session's live working/blocked/idle (pane-independent)
    openPane: 'chat:openPane' // main -> renderer push: flip a session's pane (wuphftree tools)
  },
  github: {
    issues: 'github:issues',
    myPRs: 'github:myPRs',
    pr: 'github:pr',
    myPRsAll: 'github:myPRsAll',
    mergedHeads: 'github:mergedHeads',
    reviewPRs: 'github:reviewPRs',
    listProjects: 'github:listProjects',
    projectItems: 'github:projectItems',
    myIssuesByStatus: 'github:myIssuesByStatus',
    setProjectField: 'github:setProjectField',
    prStatus: 'github:prStatus',
    prGreptile: 'github:prGreptile',
    prDiff: 'github:prDiff',
    editPr: 'github:editPr',
    setPrState: 'github:setPrState',
    resolveThread: 'github:resolveThread',
    deferThread: 'github:deferThread',
    prsInRange: 'github:prsInRange',
    prFiles: 'github:prFiles',
    enrichLinks: 'github:enrichLinks',
    weeklyStats: 'github:weeklyStats',
    stats: 'github:stats',
    issueDetail: 'github:issueDetail',
    addComment: 'github:addComment',
    setIssueState: 'github:setIssueState',
    fetchAsset: 'github:fetchAsset',
    rateLimit: 'github:rateLimit',
    repoLabels: 'github:repoLabels',
    repoAssignees: 'github:repoAssignees',
    repoMilestones: 'github:repoMilestones',
    editIssue: 'github:editIssue',
    refTitle: 'github:refTitle'
  },
  browser: {
    openTab: 'browser:openTab', // main -> renderer push (open url in web workspace)
    recordVisit: 'browser:recordVisit',
    suggest: 'browser:suggest',
    history: 'browser:history',
    removeHistory: 'browser:removeHistory',
    clearData: 'browser:clearData',
    downloads: 'browser:downloads',
    showDownloads: 'browser:showDownloads',
    showDownload: 'browser:showDownload',
    importSession: 'browser:importSession'
  },
  browserView: {
    create: 'browserView:create',
    destroy: 'browserView:destroy',
    destroyPrefix: 'browserView:destroyPrefix',
    setBounds: 'browserView:setBounds',
    setVisible: 'browserView:setVisible',
    loadURL: 'browserView:loadURL',
    goBack: 'browserView:goBack',
    goForward: 'browserView:goForward',
    reload: 'browserView:reload',
    stop: 'browserView:stop',
    find: 'browserView:find',
    stopFind: 'browserView:stopFind',
    print: 'browserView:print',
    capture: 'browserView:capture',
    snapshot: 'browserView:snapshot',
    zoom: 'browserView:zoom',
    zoomTo: 'browserView:zoomTo',
    device: 'browserView:device',
    deviceState: 'browserView:deviceState',
    openDevTools: 'browserView:openDevTools',
    pickElement: 'browserView:pickElement',
    state: 'browserView:state', // main -> renderer push (per-view nav/title/loading)
    findResult: 'browserView:findResult', // main -> renderer (found-in-page matches)
    shortcut: 'browserView:shortcut' // main -> renderer (browser keyboard shortcut from a focused page)
  },
  agent: {
    setTarget: 'agent:setTarget',
    connectClaude: 'agent:connectClaude',
    checkConnected: 'agent:checkConnected',
    command: 'agent:command',
    createSession: 'agent:createSession',
    configurePlaywright: 'agent:configurePlaywright',
    loginMcp: 'agent:loginMcp',
    authStatus: 'agent:authStatus',
    checkUpdate: 'agent:checkUpdate',
    usage: 'agent:usage',
    consumeCodexReset: 'agent:consumeCodexReset',
    installUpdate: 'agent:installUpdate',
    reauthenticate: 'agent:reauthenticate',
    info: 'agent:info',
    list: 'agent:list',
    activity: 'agent:activity' // main -> renderer push
  },
  devtools: {
    attach: 'devtools:attach',
    detach: 'devtools:detach'
  },
  settings: {
    get: 'settings:get',
    set: 'settings:set'
  },
  scheduled: {
    list: 'scheduled:list',
    create: 'scheduled:create',
    setStatus: 'scheduled:setStatus',
    runNow: 'scheduled:runNow',
    delete: 'scheduled:delete'
  },
  datadog: {
    listDashboards: 'datadog:listDashboards'
  },
  obsidian: {
    toggleWindow: 'obsidian:toggleWindow',
    hideWindow: 'obsidian:hideWindow',
    windowOpen: 'obsidian:windowOpen',
    windowChanged: 'obsidian:windowChanged',
    listNotes: 'obsidian:listNotes',
    readNote: 'obsidian:readNote',
    saveNote: 'obsidian:saveNote',
    createNote: 'obsidian:createNote',
    deleteNote: 'obsidian:deleteNote',
    renameNote: 'obsidian:renameNote',
    theme: 'obsidian:theme'
  },
  mermaid: {
    render: 'mermaid:render', // main -> renderer push (code from Claude)
    generate: 'mermaid:generate' // renderer -> main (prompt claude for a diagram)
  },
  mongo: {
    listDatabases: 'mongo:listDatabases',
    listCollections: 'mongo:listCollections',
    run: 'mongo:run',
    aiQuery: 'mongo:aiQuery'
  },
  knowledge: {
    setRelated: 'knowledge:setRelated',
    detectConnections: 'knowledge:detectConnections',
    get: 'knowledge:get',
    generate: 'knowledge:generate',
    mapInfo: 'knowledge:mapInfo'
  },
  autoUpdate: {
    status: 'autoUpdate:status',
    runNow: 'autoUpdate:runNow'
  },
  diff: {
    changes: 'diff:changes',
    fileDiff: 'diff:fileDiff',
    latestTurnChanges: 'diff:latestTurnChanges',
    turnChanges: 'diff:turnChanges',
    turnFileDiff: 'diff:turnFileDiff',
    revertTurn: 'diff:revertTurn'
  },
  gitdock: {
    status: 'gitdock:status',
    commit: 'gitdock:commit',
    push: 'gitdock:push',
    pull: 'gitdock:pull',
    createPr: 'gitdock:createPr',
    createBranch: 'gitdock:createBranch',
    merge: 'gitdock:merge',
    aiMessage: 'gitdock:aiMessage',
    checks: 'gitdock:checks',
    commits: 'gitdock:commits',
    sessionRepos: 'gitdock:sessionRepos',
    dirtyRepos: 'gitdock:dirtyRepos'
  },
  devstack: {
    services: 'devstack:services',
    configured: 'devstack:configured',
    state: 'devstack:state',
    activate: 'devstack:activate',
    stop: 'devstack:stop',
    logs: 'devstack:logs',
    status: 'devstack:status' // main -> renderer push
  },
  system: {
    writeClipboard: 'system:writeClipboard',
    openExternal: 'system:openExternal',
    openInEditor: 'system:openInEditor', // open a repo in VS Code / IntelliJ by type
    openPathWith: 'system:openPathWith',
    openPathDefault: 'system:openPathDefault',
    appIcon: 'system:appIcon',
    openFileOnGitHub: 'system:openFileOnGitHub',
    saveFileAs: 'system:saveFileAs',
    revealPath: 'system:revealPath',
    openInBrave: 'system:openInBrave',
    openInChrome: 'system:openInChrome',
    pickDirectory: 'system:pickDirectory',
    pickFiles: 'system:pickFiles',
    saveTempImage: 'system:saveTempImage',
    listFiles: 'system:listFiles',
    readTextFile: 'system:readTextFile',
    readFileDataUrl: 'system:readFileDataUrl',
    readPreviewDataUrl: 'system:readPreviewDataUrl',
    checkSetup: 'system:checkSetup',
    notify: 'system:notify',
    playNotifySound: 'system:playNotifySound',
    setAppearance: 'system:setAppearance'
  },
  menu: {
    action: 'menu:action' // main -> renderer push: a native menu item was clicked
  }
} as const

// Declare chrome variable
const chrome = window.chrome

class GitHubAuth {
  async startDeviceFlow() {
    const deviceResponse = await fetch("https://github.com/login/device/code", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: "your_github_app_client_id", // Replace with actual client ID
        scope: "repo user:email",
      }),
    })

    const deviceData = await deviceResponse.json()
    return deviceData
  }

  async pollForToken(deviceCode, interval) {
    const maxAttempts = 30 // 5 minutes max
    let attempts = 0

    while (attempts < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, interval * 1000))

      try {
        const response = await fetch("https://github.com/login/oauth/access_token", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            client_id: "your_github_app_client_id", // Replace with actual client ID
            device_code: deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          }),
        })

        const data = await response.json()

        if (data.access_token) {
          return data.access_token
        } else if (data.error === "authorization_pending") {
          attempts++
          continue
        } else {
          throw new Error(data.error_description || "Authentication failed")
        }
      } catch (error) {
        console.error("Token polling error:", error)
        break
      }
    }

    return null
  }

  async getUserInfo(token) {
    const userResponse = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github.v3+json",
      },
    })

    const userData = await userResponse.json()
    return userData
  }

  async validateToken(token) {
    const response = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github.v3+json",
      },
    })

    return response.ok
  }
}

class BackgroundAuth {
  constructor() {
    this.polling = false
    this.pollInterval = null
    this.githubAuth = new GitHubAuth()
  }

  async startPolling(deviceCode, clientId, interval = 5) {
    if (this.polling) {
      this.stopPolling()
    }

    this.polling = true

    const poll = async () => {
      if (!this.polling) return

      try {
        const response = await fetch("https://github.com/login/oauth/access_token", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: `client_id=${clientId}&device_code=${deviceCode}&grant_type=urn:ietf:params:oauth:grant-type:device_code`,
        })

        const data = await response.json()

        if (data.access_token) {
          const userResponse = await fetch("https://api.github.com/user", {
            headers: {
              Authorization: `Bearer ${data.access_token}`,
              "User-Agent": "Replit-Sync-Extension",
            },
          })

          if (userResponse.ok) {
            const userInfo = await userResponse.json()

            // Auto-create replit-projects repository
            await this.createReplitRepository(data.access_token, userInfo.login)

            // Save authentication
            await chrome.storage.sync.set({
              github_token: data.access_token,
              github_username: userInfo.login,
              github_user_info: userInfo,
            })

            // Notify popup if it's open
            this.notifyAuthComplete(data.access_token, userInfo)
          }

          this.stopPolling()
        } else if (data.error === "authorization_pending") {
          this.pollInterval = setTimeout(poll, interval * 1000)
        } else if (data.error === "slow_down") {
          this.pollInterval = setTimeout(poll, (interval + 5) * 1000)
        } else {
          this.stopPolling()
        }
      } catch (error) {
        console.error("Background polling error:", error)
        this.stopPolling()
      }
    }

    poll()
  }

  stopPolling() {
    this.polling = false
    if (this.pollInterval) {
      clearTimeout(this.pollInterval)
      this.pollInterval = null
    }
  }

  notifyAuthComplete(token, userInfo) {
    chrome.runtime
      .sendMessage({
        type: "auth-complete",
        token: token,
        userInfo: userInfo,
      })
      .catch(() => {
        // Popup might be closed, that's OK
      })
  }

  async createReplitRepository(token, username) {
    const repoName = "replit-projects"
    const repoUrl = `https://api.github.com/repos/${username}/${repoName}`

    try {
      const checkResponse = await fetch(repoUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          "User-Agent": "Replit-Sync-Extension",
        },
      })

      if (checkResponse.ok) {
        return true
      }

      if (checkResponse.status === 404) {
        const createResponse = await fetch("https://api.github.com/user/repos", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "User-Agent": "Replit-Sync-Extension",
          },
          body: JSON.stringify({
            name: repoName,
            description: "Replit projects automatically synced via browser extension",
            private: false,
            auto_init: true,
          }),
        })

        return createResponse.ok
      }

      return false
    } catch (error) {
      console.error("Repository creation error:", error)
      return false
    }
  }
}

class IconManager {
  constructor() {
    this.activeIconPaths = {
      16: "icons/icon-128.png",
      32: "icons/icon-128.png",
      48: "icons/icon-128.png",
      128: "icons/icon-128.png",
    }

    this.inactiveIconPaths = {
      16: "icons/inactive-128.png",
      32: "icons/inactive-128.png",
      48: "icons/inactive-128.png",
      128: "icons/inactive-128.png",
    }
  }

  async updateIcon(tabId, url) {
    const isReplit = url && url.includes("replit.com")

    try {
      await chrome.action.setIcon({
        tabId: tabId,
        path: isReplit ? this.activeIconPaths : this.inactiveIconPaths,
      })

      await chrome.action.setTitle({
        tabId: tabId,
        title: isReplit ? "Replit Sync - Ready to sync!" : "Replit Sync - Navigate to Replit",
      })
    } catch (error) {
      console.error("Icon update error:", error)
    }
  }
}

const backgroundAuth = new BackgroundAuth()
const iconManager = new IconManager()

class ReplitSyncBackground {
  constructor() {
    this.githubAuth = new GitHubAuth()
    this.syncManager = new SyncManager()
    this.setupMessageHandlers()
    this.setupIconUpdates()
    this.setupInstallHandler()
  }

  setupInstallHandler() {
    chrome.runtime.onInstalled.addListener((details) => {
      if (details.reason === "install") {
        console.log("Replit Sync extension installed")
        // Set default settings
        chrome.storage.local.set({
          settings: {
            autoSync: false,
            repoName: "replit-projects",
            syncPrivate: false,
          },
        })
      }
    })
  }

  setupMessageHandlers() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.type === "start-oauth-polling") {
        backgroundAuth.startPolling(request.deviceCode, request.clientId, request.interval)
        sendResponse({ success: true })
      } else if (request.type === "stop-oauth-polling") {
        backgroundAuth.stopPolling()
        sendResponse({ success: true })
      } else if (request.action === "authenticate") {
        this.authenticateWithGitHub()
          .then(sendResponse)
          .catch((error) => {
            sendResponse({ success: false, error: error.message })
          })
        return true
      } else if (request.action === "validateAuth") {
        this.validateAuthentication().then(sendResponse)
        return true
      } else if (request.action === "syncToGitHub") {
        this.syncManager
          .addToQueue(request.projectData, request.options || {})
          .then((jobId) => {
            sendResponse({ success: true, jobId })
            // Process the queue
            return this.syncManager.processQueue()
          })
          .then(() => {
            // Get the completed job result
            const history = this.syncManager.getSyncHistory()
            const job = history.find((j) => j.projectData.name === request.projectData.name)
            if (job && job.result) {
              // Send result via message to popup if it's still open
              chrome.runtime
                .sendMessage({
                  action: "syncComplete",
                  result: job.result,
                  jobId: job.id,
                })
                .catch(() => {
                  // Popup might be closed, that's fine
                })
            }
          })
          .catch((error) => {
            sendResponse({ success: false, error: error.message })
          })
        return true
      } else if (request.action === "getAuthStatus") {
        this.getAuthenticationStatus().then(sendResponse)
        return true
      } else if (request.action === "getSyncStatus") {
        const status = this.syncManager.getQueueStatus()
        const history = this.syncManager.getSyncHistory().slice(-10) // Last 10 jobs
        sendResponse({ status, history })
        return true
      } else if (request.action === "getSyncStats") {
        chrome.storage.local.get(["syncStats"]).then(({ syncStats = {} }) => {
          sendResponse({ syncStats })
        })
        return true
      }
    })
  }

  setupIconUpdates() {
    chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
      if (changeInfo.status === "complete" || changeInfo.url) {
        await iconManager.updateIcon(tabId, tab.url)
      }
    })

    chrome.tabs.onActivated.addListener(async (activeInfo) => {
      try {
        const tab = await chrome.tabs.get(activeInfo.tabId)
        await iconManager.updateIcon(activeInfo.tabId, tab.url)
      } catch (error) {
        console.error("Tab activation error:", error)
      }
    })

    chrome.runtime.onStartup.addListener(async () => {
      try {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
        if (tabs[0]) {
          await iconManager.updateIcon(tabs[0].id, tabs[0].url)
        }
      } catch (error) {
        console.error("Startup icon error:", error)
      }
    })
  }

  async authenticateWithGitHub() {
    try {
      console.log("[v0] Starting GitHub authentication...")

      // Start device flow
      const deviceFlow = await this.githubAuth.startDeviceFlow()
      console.log("[v0] Device flow started, user code:", deviceFlow.user_code)

      // Open GitHub authorization page with the complete URI
      const authUrl =
        deviceFlow.verification_uri_complete || `${deviceFlow.verification_uri}?user_code=${deviceFlow.user_code}`

      await chrome.tabs.create({
        url: authUrl,
        active: true,
      })

      // Show notification with user code
      chrome.notifications.create({
        type: "basic",
        iconUrl: "icons/icon-48.png",
        title: "Replit Sync - GitHub Authentication",
        message: `Your device code is: ${deviceFlow.user_code}\nClick to copy to clipboard.`,
        buttons: [{ title: "Copy Code" }],
      })

      // Poll for token
      console.log("[v0] Polling for authentication token...")
      const token = await this.githubAuth.pollForToken(deviceFlow.device_code, deviceFlow.interval)

      if (!token) {
        throw new Error("Failed to obtain access token")
      }

      // Get user information
      console.log("[v0] Getting user information...")
      const userData = await this.githubAuth.getUserInfo(token)

      // Store authentication data
      await chrome.storage.local.set({
        github_token: token,
        github_user: userData,
        auth_timestamp: Date.now(),
      })

      console.log("[v0] Authentication successful for user:", userData.login)

      // Show success notification
      chrome.notifications.create({
        type: "basic",
        iconUrl: "icons/icon-48.png",
        title: "Replit Sync - Connected!",
        message: `Successfully connected to GitHub as ${userData.login}`,
      })

      return { success: true, user: userData }
    } catch (error) {
      console.error("[v0] GitHub authentication error:", error)

      // Show error notification
      chrome.notifications.create({
        type: "basic",
        iconUrl: "icons/icon-48.png",
        title: "Replit Sync - Authentication Failed",
        message: error.message || "Failed to connect to GitHub",
      })

      return { success: false, error: error.message }
    }
  }

  async validateAuthentication() {
    try {
      const { github_token } = await chrome.storage.local.get(["github_token"])

      if (!github_token) {
        return { valid: false, reason: "No token stored" }
      }

      const isValid = await this.githubAuth.validateToken(github_token)

      if (!isValid) {
        // Clear invalid token
        await chrome.storage.local.remove(["github_token", "github_user", "auth_timestamp"])
        return { valid: false, reason: "Token expired or invalid" }
      }

      return { valid: true }
    } catch (error) {
      console.error("Token validation error:", error)
      return { valid: false, reason: error.message }
    }
  }

  async getAuthenticationStatus() {
    try {
      const { github_token, github_user, auth_timestamp } = await chrome.storage.local.get([
        "github_token",
        "github_user",
        "auth_timestamp",
      ])

      if (!github_token || !github_user) {
        return { authenticated: false }
      }

      // Check if token is older than 30 days (GitHub tokens don't expire but good practice)
      const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000
      if (auth_timestamp && auth_timestamp < thirtyDaysAgo) {
        // Validate token
        const validation = await this.validateAuthentication()
        if (!validation.valid) {
          return { authenticated: false, reason: validation.reason }
        }
      }

      return {
        authenticated: true,
        user: github_user,
        authenticatedAt: auth_timestamp,
      }
    } catch (error) {
      console.error("Error checking auth status:", error)
      return { authenticated: false, error: error.message }
    }
  }

  async syncProjectToGitHub(projectData, options = {}) {
    return await this.syncManager.syncProjectToGitHub(projectData, options)
  }
}

class SyncManager {
  constructor() {
    this.syncQueue = []
    this.syncHistory = []
    this.isProcessing = false
    this.maxRetries = 3
    this.retryDelay = 1000
  }

  async addToQueue(projectData, options = {}) {
    const syncJob = {
      id: this.generateJobId(),
      projectData,
      options: {
        force: options.force || false,
        createBranch: options.createBranch || false,
        branchName: options.branchName || null,
        commitMessage: options.commitMessage || null,
        ...options,
      },
      status: "queued",
      createdAt: Date.now(),
      retries: 0,
    }

    this.syncQueue.push(syncJob)

    if (!this.isProcessing) {
      this.processQueue()
    }

    return syncJob.id
  }

  async processQueue() {
    if (this.isProcessing || this.syncQueue.length === 0) {
      return
    }

    this.isProcessing = true

    while (this.syncQueue.length > 0) {
      const job = this.syncQueue.shift()
      await this.processJob(job)
    }

    this.isProcessing = false
  }

  async processJob(job) {
    try {
      job.status = "processing"
      job.startedAt = Date.now()

      console.log("[v0] Processing sync job:", job.id)

      const result = await this.syncProjectToGitHub(job.projectData, job.options)

      if (result.success) {
        job.status = "completed"
        job.result = result
        console.log("[v0] Sync job completed successfully:", job.id)
      } else {
        throw new Error(result.error || "Sync failed")
      }
    } catch (error) {
      console.error("[v0] Sync job failed:", job.id, error)

      if (job.retries < this.maxRetries) {
        job.retries++
        job.status = "retrying"

        await this.sleep(this.retryDelay * job.retries)
        this.syncQueue.unshift(job)
        console.log("[v0] Retrying sync job:", job.id, "Attempt:", job.retries)
      } else {
        job.status = "failed"
        job.error = error.message
        console.error("[v0] Sync job failed permanently:", job.id)
      }
    } finally {
      job.completedAt = Date.now()
      this.syncHistory.push(job)

      if (this.syncHistory.length > 50) {
        this.syncHistory = this.syncHistory.slice(-50)
      }
    }
  }

  async syncProjectToGitHub(projectData, options = {}) {
    try {
      const { github_token, github_user, settings } = await chrome.storage.local.get([
        "github_token",
        "github_user",
        "settings",
      ])

      if (!github_token || !github_user) {
        return { success: false, error: "Not authenticated with GitHub" }
      }

      const repoName = options.repoName || settings?.repoName || "replit-projects"
      const isPrivate = options.isPrivate ?? settings?.syncPrivate ?? false

      const repo = await this.ensureRepository(github_token, github_user.login, repoName, isPrivate)

      let targetBranch = "main"
      if (options.createBranch && options.branchName) {
        await this.createBranch(github_token, github_user.login, repoName, options.branchName)
        targetBranch = options.branchName
      }

      await this.ensureReadme(github_token, github_user.login, repoName, projectData, targetBranch)

      const uploadResults = await this.uploadProjectFiles(
        github_token,
        github_user.login,
        repoName,
        projectData,
        targetBranch,
        options,
      )

      await this.updateSyncStats(projectData.name, uploadResults)

      return {
        success: true,
        repoUrl: `https://github.com/${github_user.login}/${repoName}`,
        projectUrl: `https://github.com/${github_user.login}/${repoName}/tree/${targetBranch}/${projectData.name}`,
        branch: targetBranch,
        filesUploaded: uploadResults.filter((r) => r.status === "success").length,
        filesFailed: uploadResults.filter((r) => r.status === "failed").length,
        results: uploadResults,
      }
    } catch (error) {
      console.error("[v0] Sync error:", error)
      return { success: false, error: error.message }
    }
  }

  generateJobId() {
    return `sync_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  getSyncHistory() {
    return this.syncHistory.slice()
  }

  getQueueStatus() {
    return {
      queueLength: this.syncQueue.length,
      isProcessing: this.isProcessing,
      queue: this.syncQueue.map((job) => ({
        id: job.id,
        projectName: job.projectData.name,
        status: job.status,
        createdAt: job.createdAt,
        retries: job.retries,
      })),
    }
  }

  async ensureRepository(token, username, repoName, isPrivate) {
    const repoUrl = `https://api.github.com/repos/${username}/${repoName}`
    let repoExists = false

    try {
      const repoResponse = await fetch(repoUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "Replit-Sync-Extension/1.0",
        },
      })
      repoExists = repoResponse.ok
    } catch (error) {
      console.log("Repository does not exist, will create")
    }

    if (!repoExists) {
      await this.createRepository(token, repoName, isPrivate)
    }

    return repoName
  }

  async createRepository(token, repoName, isPrivate) {
    const response = await fetch("https://api.github.com/user/repos", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "User-Agent": "Replit-Sync-Extension/1.0",
      },
      body: JSON.stringify({
        name: repoName,
        description: "Automatically synced Replit projects",
        private: isPrivate,
        auto_init: true,
        gitignore_template: "Node",
      }),
    })

    if (!response.ok) {
      const error = await response.json()
      throw new Error(`Failed to create repository: ${error.message || response.statusText}`)
    }

    return response.json()
  }

  async createBranch(token, username, repoName, branchName) {
    const response = await fetch(`https://api.github.com/repos/${username}/${repoName}/git/refs/heads/main`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Replit-Sync-Extension/1.0",
      },
    })

    if (!response.ok) {
      const error = await response.json()
      throw new Error(`Failed to get main branch: ${error.message || response.statusText}`)
    }

    const { object } = await response.json()

    const branchResponse = await fetch(`https://api.github.com/repos/${username}/${repoName}/git/refs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "User-Agent": "Replit-Sync-Extension/1.0",
      },
      body: JSON.stringify({
        ref: `refs/heads/${branchName}`,
        sha: object.sha,
      }),
    })

    if (!branchResponse.ok) {
      const error = await branchResponse.json()
      throw new Error(`Failed to create branch: ${error.message || branchResponse.statusText}`)
    }

    return branchResponse.json()
  }

  async ensureReadme(token, username, repoName, projectData, branch) {
    const readmePath = `${projectData.name}/README.md`
    const readmeContent = `# ${projectData.name}\n\nAutomatically synced from Replit`

    const content = btoa(unescape(encodeURIComponent(readmeContent))) // Base64 encode

    const requestBody = {
      message: `Add README.md for ${projectData.name}`,
      content: content,
      branch: branch,
    }

    const response = await fetch(`https://api.github.com/repos/${username}/${repoName}/contents/${readmePath}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github.v3+json",
        "Content-Type": "application/json",
        "User-Agent": "Replit-Sync-Extension/1.0",
      },
      body: JSON.stringify(requestBody),
    })

    if (!response.ok) {
      const errorData = await response.json()
      console.error(`Failed to create README.md: ${errorData.message || response.statusText}`)
    }
  }

  async uploadProjectFiles(token, username, repoName, projectData, branch, options = {}) {
    const results = []

    for (const file of projectData.files) {
      try {
        const filePath = `${projectData.name}/${file.path}`

        // Check if file already exists to get SHA for updates
        let sha = null
        try {
          const existingResponse = await fetch(
            `https://api.github.com/repos/${username}/${repoName}/contents/${filePath}`,
            {
              headers: {
                Authorization: `Bearer ${token}`,
                Accept: "application/vnd.github.v3+json",
                "User-Agent": "Replit-Sync-Extension/1.0",
              },
            },
          )

          if (existingResponse.ok) {
            const existingData = await existingResponse.json()
            sha = existingData.sha
          }
        } catch (error) {
          // File doesn't exist, which is fine
        }

        const content = btoa(unescape(encodeURIComponent(file.content))) // Base64 encode

        const requestBody = {
          message: `${sha ? "Update" : "Add"} ${file.path} from Replit project ${projectData.name}`,
          content: content,
          branch: branch,
        }

        if (sha) {
          requestBody.sha = sha
        }

        const response = await fetch(`https://api.github.com/repos/${username}/${repoName}/contents/${filePath}`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github.v3+json",
            "Content-Type": "application/json",
            "User-Agent": "Replit-Sync-Extension/1.0",
          },
          body: JSON.stringify(requestBody),
        })

        if (response.ok) {
          results.push({ file: filePath, status: "success" })
        } else {
          const errorData = await response.json()
          results.push({
            file: filePath,
            status: "failed",
            error: errorData.message || response.statusText,
          })
        }
      } catch (error) {
        results.push({ file: file.path, status: "failed", error: error.message })
      }
    }

    return results
  }

  async updateSyncStats(projectName, uploadResults) {
    chrome.storage.local.get(["syncStats"]).then(({ syncStats = {} }) => {
      syncStats[projectName] = {
        lastSync: Date.now(),
        filesUploaded: uploadResults.filter((r) => r.status === "success").length,
        filesFailed: uploadResults.filter((r) => r.status === "failed").length,
      }

      chrome.storage.local.set({ syncStats })
    })
  }
}

// Initialize background script
new ReplitSyncBackground()

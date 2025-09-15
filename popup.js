const chrome = window.chrome

class ReplitSyncPopup {
  constructor() {
    this.currentView = "loading"
    this.setupElements()
    this.attachEventListeners()
    this.checkWhatToShow()
  }

  setupElements() {
    this.elements = {
      // Different screens
      authView: document.getElementById("authView"),
      codeView: document.getElementById("codeView"),
      mainView: document.getElementById("mainView"),
      notReplitView: document.getElementById("notReplitView"),

      // Auth elements
      authButton: document.getElementById("authButton"),
      authCode: document.getElementById("authCode"),
      openGitHubBtn: document.getElementById("openGitHubBtn"),

      // Main view elements
      userInfo: document.getElementById("userInfo"),
      githubStatus: document.getElementById("github-status"),
      githubIndicator: document.getElementById("github-indicator"),
      replitStatus: document.getElementById("replit-status"),
      replitIndicator: document.getElementById("replit-indicator"),
      syncButton: document.getElementById("syncButton"),
      viewRepoBtn: document.getElementById("viewRepoBtn"),
      logoutButton: document.getElementById("logoutButton"),

      // Progress elements
      progressSection: document.getElementById("progressSection"),
      progressFill: document.getElementById("progressFill"),
      progressText: document.getElementById("progressText"),

      // Other elements
      goReplitBtn: document.getElementById("goReplitBtn"),
      status: document.getElementById("status"),
    }
  }

  attachEventListeners() {
    this.elements.authButton.addEventListener("click", () => this.startAuth())
    this.elements.openGitHubBtn.addEventListener("click", () => this.openGitHubPage())
    this.elements.syncButton.addEventListener("click", () => this.doSync())
    this.elements.viewRepoBtn.addEventListener("click", () => this.openRepository())
    this.elements.logoutButton.addEventListener("click", () => this.signOut())
    this.elements.goReplitBtn.addEventListener("click", () => this.openReplit())

    // Make the auth code clickable to copy
    this.elements.authCode.addEventListener("click", () => this.copyCodeToClipboard())

    // Listen for updates from the background script
    chrome.runtime.onMessage.addListener((message) => {
      this.handleMessage(message)
    })
  }

  async checkWhatToShow() {
    try {
      // First, see if the user is already logged in
      const authResponse = await chrome.runtime.sendMessage({ action: "getAuthStatus" })

      if (authResponse.authenticated) {
        await this.checkIfOnReplit()
      } else {
        this.showView("auth")
      }
    } catch (error) {
      console.error("Couldn't check login status:", error)
      this.showView("auth")
    }
  }

  async checkIfOnReplit() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })

      // Are we actually on Replit?
      if (!tab.url || !tab.url.includes("replit.com")) {
        this.showView("notReplit")
        return
      }

      // Try to get info about the current project
      try {
        const response = await chrome.tabs.sendMessage(tab.id, { action: "getProjectInfo" })
        if (response && response.projectName) {
          this.showMainScreen(response)
        } else {
          this.showView("notReplit")
        }
      } catch (error) {
        console.log("Looks like we're not on a project page")
        this.showView("notReplit")
      }
    } catch (error) {
      console.error("Had trouble checking the current page:", error)
      this.showView("notReplit")
    }
  }

  async startAuth() {
    try {
      this.showMessage("Getting ready to connect to GitHub...", "info")

      const response = await chrome.runtime.sendMessage({ action: "startAuth" })

      if (response.success) {
        this.elements.authCode.textContent = response.userCode
        this.authData = response
        this.showView("code")
        this.waitForAuth()
      } else {
        this.showMessage("Couldn't start the login process", "error")
      }
    } catch (error) {
      console.error("Login failed:", error)
      this.showMessage("Something went wrong with login", "error")
    }
  }

  async openGitHubPage() {
    if (this.authData && this.authData.verificationUri) {
      chrome.tabs.create({ url: this.authData.verificationUri })
    }
  }

  async waitForAuth() {
    if (!this.authData) return

    try {
      const response = await chrome.runtime.sendMessage({
        action: "pollAuth",
        deviceCode: this.authData.deviceCode,
      })

      if (response.success) {
        this.showMessage("Successfully connected to GitHub!", "success")
        await this.checkIfOnReplit()
      } else if (response.pending) {
        // Continue polling
        setTimeout(() => this.waitForAuth(), this.authData.interval * 1000)
      } else {
        this.showMessage("Login failed", "error")
        this.showView("auth")
      }
    } catch (error) {
      console.error("Auth polling error:", error)
      this.showMessage("Login failed", "error")
      this.showView("auth")
    }
  }

  async showMainScreen(projectInfo) {
    // Get user info
    const authResponse = await chrome.runtime.sendMessage({ action: "getAuthStatus" })

    if (authResponse.authenticated) {
      this.elements.userInfo.textContent = `Logged in as ${authResponse.user.login}`
      this.elements.githubStatus.textContent = "Connected"
      this.elements.githubIndicator.className = "status-indicator status-connected"

      this.elements.replitStatus.textContent = projectInfo.projectName
      this.elements.replitIndicator.className = "status-indicator status-connected"

      this.currentProjectInfo = projectInfo
      this.showView("main")
    } else {
      this.showView("auth")
    }
  }

  async doSync() {
    if (!this.currentProjectInfo) {
      this.showMessage("No project found to sync", "error")
      return
    }

    try {
      this.elements.syncButton.disabled = true
      this.showProgress(true, 10, "Looking at your project files...")

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })

      this.showProgress(true, 30, "Reading your code...")
      const extractResponse = await chrome.tabs.sendMessage(tab.id, {
        action: "extractProjectData",
      })

      if (!extractResponse || !extractResponse.success) {
        throw new Error("Couldn't read your project files")
      }

      this.showProgress(true, 60, "Uploading to GitHub...")

      const syncResponse = await chrome.runtime.sendMessage({
        action: "syncToGitHub",
        projectData: extractResponse.projectData,
      })

      if (syncResponse.success) {
        this.showProgress(true, 100, "All done!")

        setTimeout(() => {
          this.showProgress(false)
          this.showMessage(`Successfully synced ${syncResponse.filesUploaded} files!`, "success")

          if (syncResponse.repoUrl) {
            this.elements.viewRepoBtn.onclick = () => chrome.tabs.create({ url: syncResponse.repoUrl })
            this.elements.viewRepoBtn.classList.remove("hidden")
          }
        }, 1000)
      } else {
        throw new Error(syncResponse.error || "Sync didn't work")
      }
    } catch (error) {
      console.error("Sync failed:", error)
      this.showProgress(false)
      this.showMessage(error.message || "Something went wrong with the sync", "error")
    } finally {
      this.elements.syncButton.disabled = false
    }
  }

  async openRepository() {
    try {
      const response = await chrome.runtime.sendMessage({ action: "getLastSyncRepo" })
      if (response.repoUrl) {
        chrome.tabs.create({ url: response.repoUrl })
      }
    } catch (error) {
      console.error("Error opening repository:", error)
    }
  }

  async signOut() {
    try {
      await chrome.runtime.sendMessage({ action: "logout" })
      this.showView("auth")
      this.showMessage("Logged out successfully", "info")
    } catch (error) {
      console.error("Logout error:", error)
      this.showMessage("Logout failed", "error")
    }
  }

  openReplit() {
    chrome.tabs.create({ url: "https://replit.com" })
  }

  copyCodeToClipboard() {
    const code = this.elements.authCode.textContent
    if (code && code !== "Loading…") {
      navigator.clipboard
        .writeText(code)
        .then(() => {
          this.showMessage("Copied to clipboard!", "success", 2000)
        })
        .catch(() => {
          // Fallback for older browsers
          const textArea = document.createElement("textarea")
          textArea.value = code
          document.body.appendChild(textArea)
          textArea.select()
          document.execCommand("copy")
          document.body.removeChild(textArea)
          this.showMessage("Copied to clipboard!", "success", 2000)
        })
    }
  }

  showView(viewName) {
    // Hide all views
    Object.values(this.elements).forEach((element) => {
      if (element && element.classList && element.classList.contains("view")) {
        element.classList.add("hidden")
      }
    })

    // Show selected view
    const viewMap = {
      auth: this.elements.authView,
      code: this.elements.codeView,
      main: this.elements.mainView,
      notReplit: this.elements.notReplitView,
    }

    const targetView = viewMap[viewName]
    if (targetView) {
      targetView.classList.remove("hidden")
      this.currentView = viewName
    }
  }

  showProgress(show = true, progress = 0, text = "Processing...") {
    this.elements.progressSection.style.display = show ? "block" : "none"
    if (show) {
      this.elements.progressFill.style.width = `${progress}%`
      this.elements.progressText.textContent = text
    }
  }

  showMessage(message, type = "info", duration = 4000) {
    this.elements.status.textContent = message
    this.elements.status.className = `status ${type}`
    this.elements.status.classList.remove("hidden")

    setTimeout(() => {
      this.elements.status.classList.add("hidden")
    }, duration)
  }

  handleMessage(message) {
    // Handle updates from the background script
    switch (message.action) {
      case "syncProgress":
        this.showProgress(true, message.progress, message.text)
        break
      case "syncComplete":
        this.showProgress(false)
        if (message.success) {
          this.showMessage(`Sync completed! ${message.filesUploaded} files uploaded.`, "success")
        } else {
          this.showMessage(message.error || "Sync failed", "error")
        }
        break
      case "authComplete":
        this.showMessage("Successfully connected to GitHub!", "success")
        this.checkIfOnReplit()
        break
    }
  }
}

// Start everything up when the page loads
document.addEventListener("DOMContentLoaded", () => {
  new ReplitSyncPopup()
})

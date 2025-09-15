// GitHub OAuth configuration and utilities
class GitHubAuth {
  constructor() {
    // We're using GitHub's device flow since it works great for browser extensions
    // This client ID is just for demo purposes - you'd want your own in production
    this.clientId = "Iv1.b507a08c87ecfe98"
    this.scopes = "repo user:email"
    this.baseUrl = "https://github.com/login"
    this.apiUrl = "https://api.github.com"
    this.chrome = window.chrome
  }

  async startDeviceFlow() {
    try {
      // Make sure we have the right permissions first
      await this.checkPermissions()

      const response = await fetch(`${this.baseUrl}/device/code`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          client_id: this.clientId,
          scope: this.scopes,
        }),
      })

      if (!response.ok) {
        throw new Error(`Something went wrong: ${response.status} ${response.statusText}`)
      }

      const data = await response.json()

      if (data.error) {
        throw new Error(data.error_description || data.error)
      }

      return {
        device_code: data.device_code,
        user_code: data.user_code,
        verification_uri: data.verification_uri,
        verification_uri_complete: data.verification_uri_complete,
        expires_in: data.expires_in,
        interval: data.interval,
      }
    } catch (error) {
      console.error("Couldn't start the authentication process:", error)
      throw error
    }
  }

  async pollForToken(deviceCode, interval = 5, maxAttempts = 60) {
    let attempts = 0

    // Keep checking until GitHub tells us the user has authorized the app
    while (attempts < maxAttempts) {
      await this.sleep(interval * 1000)

      try {
        const response = await fetch(`${this.baseUrl}/oauth/access_token`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            client_id: this.clientId,
            device_code: deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          }),
        })

        const data = await response.json()

        if (data.access_token) {
          // Success! We got the token
          return data.access_token
        } else if (data.error === "authorization_pending") {
          // User hasn't authorized yet, keep waiting
          attempts++
          continue
        } else if (data.error === "slow_down") {
          // GitHub wants us to slow down our requests
          interval = Math.min(interval * 2, 30)
          attempts++
          continue
        } else if (data.error === "expired_token") {
          throw new Error("The authorization code expired. Please try again.")
        } else if (data.error === "access_denied") {
          throw new Error("Authorization was cancelled.")
        } else {
          throw new Error(data.error_description || data.error || "Something unexpected happened")
        }
      } catch (error) {
        if (error.message.includes("expired") || error.message.includes("cancelled")) {
          throw error
        }
        console.error("Had trouble checking authorization status:", error)
        attempts++
      }
    }

    throw new Error("Authorization took too long. Please try again.")
  }

  async getUserInfo(token) {
    try {
      const response = await fetch(`${this.apiUrl}/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "ReplPush-Extension/1.0",
        },
      })

      if (!response.ok) {
        throw new Error(`Failed to get user info: ${response.status}`)
      }

      return await response.json()
    } catch (error) {
      console.error("Failed to get user info:", error)
      throw error
    }
  }

  async validateToken(token) {
    try {
      const response = await fetch(`${this.apiUrl}/user`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "ReplPush-Extension/1.0",
        },
      })

      return response.ok
    } catch (error) {
      console.error("Token validation failed:", error)
      return false
    }
  }

  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }

  async saveAuth(token, userInfo) {
    return new Promise((resolve) => {
      this.chrome.storage.sync.set(
        {
          github_token: token,
          github_username: userInfo.login,
          github_user_info: userInfo,
        },
        resolve,
      )
    })
  }

  async loadAuth() {
    return new Promise((resolve) => {
      this.chrome.storage.sync.get(["github_token", "github_username", "github_user_info"], resolve)
    })
  }

  async clearAuth() {
    return new Promise((resolve) => {
      this.chrome.storage.sync.remove(["github_token", "github_username", "github_user_info"], resolve)
    })
  }

  async checkPermissions() {
    try {
      const hasPermissions = await this.chrome.permissions.contains({
        origins: ["https://github.com/*"],
      })

      if (!hasPermissions) {
        const granted = await this.chrome.permissions.request({
          origins: ["https://github.com/*"],
        })

        if (!granted) {
          throw new Error("We need access to GitHub to sync your projects. Please allow the permission.")
        }
      }
      return true
    } catch (permError) {
      console.warn("Couldn't check permissions:", permError)
      return false
    }
  }
}

// Export for use in other scripts
if (typeof module !== "undefined" && module.exports) {
  module.exports = GitHubAuth
} else if (typeof window !== "undefined") {
  window.GitHubAuth = GitHubAuth
}

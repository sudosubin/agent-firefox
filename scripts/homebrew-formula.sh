#!/usr/bin/env bash
# Prints the Homebrew formula for a release: homebrew-formula.sh VERSION ARCHIVE_DIR
set -euo pipefail
version=$1
archives=$2

asset() {
  local file="agent-firefox-$1.tar.xz" sum
  sum=$(sha256sum "$archives/$file") || return
  printf '      url "https://github.com/sudosubin/agent-firefox/releases/download/v%s/%s"\n' "$version" "$file"
  printf '      sha256 "%s"\n' "${sum%% *}"
}

# Assigned before printing, so a missing archive leaves no partial formula.
mac_arm=$(asset aarch64-apple-darwin)
mac_intel=$(asset x86_64-apple-darwin)
linux_arm=$(asset aarch64-unknown-linux-gnu)
linux_intel=$(asset x86_64-unknown-linux-gnu)

cat <<FORMULA
class AgentFirefox < Formula
  desc "Let an AI agent operate selected tabs in your own Firefox profile"
  homepage "https://github.com/sudosubin/agent-firefox"
  version "$version"
  license "MIT"

  on_macos do
    on_arm do
$mac_arm
    end
    on_intel do
$mac_intel
    end
  end

  on_linux do
    on_arm do
$linux_arm
    end
    on_intel do
$linux_intel
    end
  end

  def install
    bin.install "agent-firefox"
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/agent-firefox --version").strip
  end
end
FORMULA

// Ligatures Attachments: hands the Ligatures helper one photo or file from Messages at a time.
//
// macOS has one permission that covers Messages’ files, Full Disk Access, and it covers every other
// file too. So this is a program of its own, small enough to read, that holds the permission instead
// of the helper. Before it opens any file it has macOS lock it to reading ~/Library/Messages/Attachments
// (sandbox_init): no other files, no writing, no network, no starting programs.
//
// launchd starts it for each request, with the connection as standard input and output:
//   <path>\n   →  OK <size>\n<the file>   or   NO <why>\n
//   ?\n        →  OK 0\n if it’s allowed to read there, or NO EPERM\n if not
// NO SANDBOX\n means its own lock got in the way, not the permission.
//
// CHANGING THIS FILE, Info.plist OR build.sh MEANS MACOS DROPS THE PERMISSION on every Mac that has
// it, since it’s given to these exact bytes. Helper updates leave the program alone for that reason.
#include <errno.h>
#include <dirent.h>
#include <fcntl.h>
#include <pwd.h>
#include <sandbox.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/param.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

static void put(const char *p, size_t n) {
  while (n > 0) {
    ssize_t w = write(STDOUT_FILENO, p, n);
    if (w < 0 && errno == EINTR) continue;
    if (w <= 0) exit(1);
    p += w;
    n -= (size_t)w;
  }
}

static void no(const char *why) {
  char line[64];
  put(line, (size_t)snprintf(line, sizeof line, "NO %s\n", why));
  exit(0);
}

static void failed(int e) {
  no(e == EPERM || e == EACCES ? "EPERM" : e == ENOENT || e == ENOTDIR ? "ENOENT" : e == ELOOP ? "ELSEWHERE" : "EIO");
}

int main(void) {
  alarm(60);

  // Only for programs running as the same person.
  uid_t uid;
  gid_t gid;
  if (getpeereid(STDIN_FILENO, &uid, &gid) != 0 || uid != getuid()) return 1;

  char want[MAXPATHLEN + 1];
  size_t n = 0;
  for (;;) {
    char c;
    ssize_t r = read(STDIN_FILENO, &c, 1);
    if (r < 0 && errno == EINTR) continue;
    if (r != 1) return 1;
    if (c == '\n') break;
    if (c == '\0' || n >= MAXPATHLEN - 1) no("ELSEWHERE");
    want[n++] = c;
  }
  want[n] = '\0';

  // The account’s real home, not $HOME, which whoever starts a program can set.
  const struct passwd *me = getpwuid(getuid());
  if (!me || !me->pw_dir) no("EIO");
  char folder[MAXPATHLEN], home[MAXPATHLEN];
  if (snprintf(folder, sizeof folder, "%s/Library/Messages/Attachments", me->pw_dir) >= (int)sizeof folder) no("EIO");

  // Without the permission, this is what macOS refuses.
  int root = open(folder, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  if (root < 0) failed(errno);
  if (fcntl(root, F_GETPATH, home) != 0) failed(errno);

  // From here on macOS itself refuses anything else, whatever this program is asked.
  char rules[2 * MAXPATHLEN];
  char *why = NULL;
  if (strpbrk(folder, "\"\\")) no("EIO");
  snprintf(rules, sizeof rules, "(version 1)(deny default)(allow file-read-metadata)(allow file-read* (subpath \"%s\"))", folder);
  if (sandbox_init(rules, 0, &why) != 0) no("SANDBOX");

  if (strcmp(want, "?") == 0) {
    DIR *d = opendir(folder);
    if (!d) no("SANDBOX");
    closedir(d);
    put("OK 0\n", 5);
    return 0;
  }

  // Open first, then ask the system where the open file really is, so that no “..”, link or
  // last-moment swap can point this anywhere else.
  int fd = open(want, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) {
    // Never say whether a file elsewhere exists.
    int e = errno;
    if (strncmp(want, folder, strlen(folder)) != 0 || strstr(want, "/../")) no("ELSEWHERE");
    if (e == EPERM) no("SANDBOX");
    failed(e);
  }
  char real[MAXPATHLEN];
  struct stat s;
  size_t len = strlen(home);
  if (fcntl(fd, F_GETPATH, real) != 0 || strncmp(real, home, len) != 0 || real[len] != '/') no("ELSEWHERE");
  if (fstat(fd, &s) != 0 || !S_ISREG(s.st_mode)) no("ELSEWHERE");
  if (s.st_size > 500LL * 1024 * 1024) no("EFBIG");

  char line[64];
  put(line, (size_t)snprintf(line, sizeof line, "OK %lld\n", (long long)s.st_size));
  static char piece[1 << 16];
  for (off_t left = s.st_size; left > 0;) {
    ssize_t r = read(fd, piece, left < (off_t)sizeof piece ? (size_t)left : sizeof piece);
    if (r < 0 && errno == EINTR) continue;
    if (r <= 0) return 1; // cut short: the helper sees fewer bytes than promised
    put(piece, (size_t)r);
    left -= r;
  }
  return 0;
}

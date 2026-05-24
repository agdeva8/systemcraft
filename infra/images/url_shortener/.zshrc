# History
HISTSIZE=10000
SAVEHIST=10000
HISTFILE=~/.zsh_history
setopt hist_ignore_dups hist_ignore_all_dups share_history hist_find_no_dups hist_reduce_blanks
setopt auto_cd pushd_silent

# Completion
autoload -Uz compinit && compinit
zstyle ':completion:*' menu select
zstyle ':completion:*' list-colors "${(s.:.)LS_COLORS}"
zstyle ':completion:*' matcher-list 'm:{a-z}={A-Za-z}' 'r:|[._-]=* r:|=*' 'l:|=* r:|=*'
zstyle ':completion:*:descriptions' format '%F{yellow}-- %d --%f'

# Prompt with git branch
autoload -Uz vcs_info
precmd() { vcs_info }
zstyle ':vcs_info:git:*' formats ' %F{magenta}(%b)%f'
setopt prompt_subst
PROMPT='%F{green}%n%f%F{white}@%f%F{cyan}%m%f %F{yellow}%~%f${vcs_info_msg_0_}
%F{white}❯%f '

# Plugins (Debian package paths)
[[ -f /usr/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh ]] && \
    source /usr/share/zsh-syntax-highlighting/zsh-syntax-highlighting.zsh
[[ -f /usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh ]] && \
    source /usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh

# Autosuggestion style — subtle gray
ZSH_AUTOSUGGEST_HIGHLIGHT_STYLE='fg=240'
ZSH_AUTOSUGGEST_STRATEGY=(history completion)

# Key bindings — emacs base + common shortcuts
bindkey -e
bindkey '^[[A' history-search-backward   # up arrow
bindkey '^[[B' history-search-forward    # down arrow
bindkey '^[[1;5C' forward-word           # ctrl-right
bindkey '^[[1;5D' backward-word          # ctrl-left

# Colors
export LS_COLORS='di=1;34:ln=35:so=32:pi=33:ex=31:bd=34;46:cd=34;43:su=30;41:sg=30;46:tw=30;42:ow=30;43'
alias ls='ls --color=auto'
alias ll='ls -lah --color=auto'
alias la='ls -A --color=auto'
alias l='ls -F --color=auto'
alias grep='grep --color=auto'
alias diff='diff --color=auto'

# App shortcuts
alias logs='tail -f /var/log/supervisor/app.log'
alias pglogs='tail -f /var/log/supervisor/postgres.log'
alias redislogs='tail -f /var/log/supervisor/redis.log'
alias pgconn='psql -U postgres -d urlshortener'
alias svctl='supervisorctl'
alias svstat='supervisorctl status'

# Postgres helpers
alias pg_conns="psql -U postgres -d urlshortener -c 'SELECT count(*), state FROM pg_stat_activity GROUP BY state;'"
alias pg_slow="psql -U postgres -d urlshortener -c 'SELECT query, calls, mean_exec_time::int FROM pg_stat_statements ORDER BY mean_exec_time DESC LIMIT 10;'"

# Editor
export EDITOR=vim
export PAGER=less
export LESS='-R'

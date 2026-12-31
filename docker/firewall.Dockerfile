# Loads the rules of firewall.nft and waits. See docs/mac-runner.md.
FROM alpine:3.22
RUN apk add --no-cache nftables
COPY docker/firewall.nft docker/firewall.sh /etc/ally/
HEALTHCHECK --interval=5s --timeout=3s --start-period=2s --retries=3 \
  CMD nft list table inet ally >/dev/null 2>&1
CMD ["sh", "/etc/ally/firewall.sh"]

# the dashboard: Vue + Vite + TypeScript (frontend/), built into web_dist/
FROM registry.access.redhat.com/ubi9/nodejs-22:latest AS frontend
WORKDIR /opt/app-root/src/frontend
COPY --chown=1001:0 frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
# exactly the pnpm that package.json pins (the image has no Corepack); pnpm is a single package with no
# dependencies, installed without running scripts. It then installs the dashboard's locked dependencies.
RUN PNPM_VERSION=$(node -p 'require("./package.json").packageManager.split("@")[1]') \
    && npm install --prefix /opt/app-root/src/.pnpm --ignore-scripts --no-audit --no-fund "pnpm@${PNPM_VERSION}" \
    && /opt/app-root/src/.pnpm/node_modules/.bin/pnpm install --frozen-lockfile
COPY --chown=1001:0 frontend/ ./
RUN /opt/app-root/src/.pnpm/node_modules/.bin/pnpm build

FROM registry.access.redhat.com/ubi9/ubi-minimal:latest

LABEL org.opencontainers.image.authors="CodeReady Containers <devtools-cdk@redhat.com>"

ENV TKN_URL="https://github.com/tektoncd/cli/releases/download/v0.42.0/tkn_0.42.0_Linux_x86_64.tar.gz"
ENV OC_URL="https://mirror.openshift.com/pub/openshift-v4/clients/ocp/latest/openshift-client-linux.tar.gz"

RUN microdnf install -y openssh-clients sshpass zip bash jq python3 pip tar \
    && curl -kLO ${OC_URL} \
    && tar xzvf openshift-client-linux.tar.gz -C /usr/local/bin \
    && rm -f openshift-client-linux.tar.gz \
    && curl -kL ${TKN_URL} -o tkn.tar.gz \
    && tar xvzf tkn.tar.gz -C /usr/local/bin \
    && rm -f tkn.tar.gz \
    && pip install --no-cache-dir paramiko flask \
    && microdnf clean all \
    && chmod 777 -R /opt/

COPY *.py /opt/
# the nightly schedule (see schedule.py); SCHEDULE_URL can point elsewhere
COPY timesheet.csv machine-names.csv /opt/
COPY --from=frontend /opt/app-root/src/web_dist/ /opt/web_dist/

EXPOSE 8080

ENTRYPOINT ["python3", "/opt/control.py"]

import yaml, os

def load_config():
    with open("config.yaml") as f:
        cfg = yaml.safe_load(f)
    env = os.environ.get("APP_ENV", "development")
    path = os.path.join(cfg["env_overrides"], f"{env}.yaml")
    if os.path.exists(path):
        with open(path) as f:
            cfg["listen"].update(yaml.safe_load(f).get("listen", {}))
    return cfg

MAX_RETRIES = int(os.environ.get("ORDERS_MAX_RETRIES", 5))
